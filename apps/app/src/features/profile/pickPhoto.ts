import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import {
  AVATAR_MAX_BYTES,
  AVATAR_QUALITY,
  AVATAR_SIDE_PX,
  PHOTO_MESSAGES,
  base64ToBytes,
  checkPickedImage,
  sniffImageType,
  type AvatarProblem,
} from './avatarService';

/**
 * Picks a photo from the library, checks it, centre-crops it to a square and re-encodes it as a JPEG at 256 pixels (well under the 512 KB limit).
 * Re-encoding also removes location and other camera metadata. Nothing is uploaded here.
 *
 *   Phone  the system photo picker (Android Photo Picker, iOS PHPicker). It shows only the photo the person chooses, so TripMate asks for NO
 *          storage, gallery, camera or microphone permission. (Asking for gallery permission first, as an earlier version did, can never succeed
 *          on Android 13 and later and would block the picker.)
 *   Web    the browser's file chooser, through the same API.
 */
export type PickResult = { ok: true; jpeg: Uint8Array; bytes: number } | { ok: false; problem: AvatarProblem | 'cancelled' | 'no_access' | 'failed'; message: string };

const looksLikePermissionProblem = (e: unknown) => /permission|denied|not granted|E_MISSING_PERMISSION/i.test(e instanceof Error ? `${e.name} ${e.message}` : String(e));

export async function pickAndPrepareAvatar(): Promise<PickResult> {
  let picked: ImagePicker.ImagePickerResult;
  try {
    picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 1, // we compress ourselves, once, in a known way
      base64: false,
      exif: false,
      allowsMultipleSelection: false,
    });
  } catch (e) {
    return looksLikePermissionProblem(e)
      ? { ok: false, problem: 'no_access', message: PHOTO_MESSAGES.noAccess }
      : { ok: false, problem: 'failed', message: PHOTO_MESSAGES.openFailed };
  }
  if (picked.canceled || !picked.assets?.[0]) return { ok: false, problem: 'cancelled', message: '' };
  const asset = picked.assets[0];

  // The first bytes show the real type (a file can claim to be a photo and be something else). If they cannot be read, the declared type decides,
  // and the image processor below refuses anything that is not a decodable image.
  const head = await readHead(asset.uri).catch(() => null);
  const check = checkPickedImage({ bytes: asset.fileSize ?? 0, width: asset.width ?? null, height: asset.height ?? null, head, mimeType: asset.mimeType ?? null });
  if (!check.ok) return check;

  try {
    const side = Math.min(asset.width, asset.height);
    const originX = Math.floor((asset.width - side) / 2);
    const originY = Math.floor((asset.height - side) / 2);
    const out = await ImageManipulator.ImageManipulator.manipulate(asset.uri)
      .crop({ originX, originY, width: side, height: side })
      .resize({ width: AVATAR_SIDE_PX, height: AVATAR_SIDE_PX })
      .renderAsync();
    // Smaller and smaller until it fits (a 256 px photo is far below the limit already; this only guards the rule).
    for (const quality of [AVATAR_QUALITY, 0.6, 0.4]) {
      const saved = await out.saveAsync({ format: ImageManipulator.SaveFormat.JPEG, compress: quality, base64: true });
      const jpeg = saved.base64 ? base64ToBytes(saved.base64) : await readBytes(saved.uri).catch(() => null);
      if (!jpeg || sniffImageType(jpeg) !== 'jpeg') return { ok: false, problem: 'type', message: PHOTO_MESSAGES.processFailed };
      if (jpeg.length <= AVATAR_MAX_BYTES) return { ok: true, jpeg, bytes: jpeg.length };
    }
    return { ok: false, problem: 'too_large', message: PHOTO_MESSAGES.tooBig };
  } catch {
    return { ok: false, problem: 'failed', message: PHOTO_MESSAGES.processFailed };
  }
}

async function readHead(uri: string): Promise<Uint8Array> {
  return (await readBytes(uri, 16)) ?? new Uint8Array();
}

/** Reads a local file or blob address into bytes (the website's picker returns a blob address; the phone's a file address). */
async function readBytes(uri: string, limit?: number): Promise<Uint8Array> {
  const res = await fetch(uri);
  const buf = new Uint8Array(await res.arrayBuffer());
  return limit ? buf.subarray(0, limit) : buf;
}
