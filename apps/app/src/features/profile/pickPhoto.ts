import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { AVATAR_QUALITY, AVATAR_SIDE_PX, checkPickedImage, sniffImageType, type AvatarProblem } from './avatarService';

/**
 * Picks a photo from the library (native: the system picker; web: the browser's file chooser, through the same API), checks it, centre-crops
 * it to a square and re-encodes it as a JPEG at 256 pixels. Re-encoding also removes location and other camera metadata.
 * Nothing is uploaded here.
 */
export type PickResult = { ok: true; jpeg: Uint8Array; bytes: number } | { ok: false; problem: AvatarProblem | 'cancelled'; message: string };

export async function pickAndPrepareAvatar(): Promise<PickResult> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted && Platform_isNative()) {
    return { ok: false, problem: 'unreadable', message: 'TripMate needs access to your photos to choose a profile picture. You can allow it in your phone settings.' };
  }
  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1, // we compress ourselves, once, in a known way
    base64: false,
    exif: false,
    allowsMultipleSelection: false,
  });
  if (picked.canceled || !picked.assets?.[0]) return { ok: false, problem: 'cancelled', message: '' };
  const asset = picked.assets[0];

  // read the first bytes to check the real type (a file can claim to be a photo and be something else)
  const head = await readHead(asset.uri);
  const check = checkPickedImage({ bytes: asset.fileSize ?? 0, width: asset.width ?? null, height: asset.height ?? null, head });
  if (!check.ok) return check;

  const side = Math.min(asset.width!, asset.height!);
  const originX = Math.floor((asset.width! - side) / 2);
  const originY = Math.floor((asset.height! - side) / 2);
  const out = await ImageManipulator.ImageManipulator.manipulate(asset.uri)
    .crop({ originX, originY, width: side, height: side })
    .resize({ width: AVATAR_SIDE_PX, height: AVATAR_SIDE_PX })
    .renderAsync();
  const saved = await out.saveAsync({ format: ImageManipulator.SaveFormat.JPEG, compress: AVATAR_QUALITY });
  const jpeg = await readBytes(saved.uri);
  if (sniffImageType(jpeg) !== 'jpeg') return { ok: false, problem: 'type', message: 'Choose a JPEG, PNG or WebP photo.' };
  return { ok: true, jpeg, bytes: jpeg.length };
}

function Platform_isNative(): boolean {
  return (globalThis as { navigator?: { product?: string } }).navigator?.product === 'ReactNative';
}

async function readHead(uri: string): Promise<Uint8Array> {
  return (await readBytes(uri, 16)) ?? new Uint8Array();
}

/** Reads a local file or blob URL into bytes. On the web the picker returns a blob URL; natively a file URI. */
async function readBytes(uri: string, limit?: number): Promise<Uint8Array> {
  const res = await fetch(uri);
  const buf = new Uint8Array(await res.arrayBuffer());
  return limit ? buf.subarray(0, limit) : buf;
}
