import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import type { CropRect } from '../../lib/cropMath';
import {
  AVATAR_QUALITY,
  PHOTO_MESSAGES,
  base64ToBytes,
  checkPickedImage,
  sniffImageType,
  type AvatarProblem,
} from './avatarService';

/**
 * Choosing and preparing a photo, in two separate steps with the crop editor (components/PhotoCropModal) between them. Nothing is uploaded here.
 *
 *   Phone  the system photo picker (Android Photo Picker, iOS PHPicker). It shows only the photo the person chooses, so TripMate asks for NO
 *          storage, gallery, camera or microphone permission. (Asking for gallery permission first, as an earlier version did, can never succeed
 *          on Android 13 and later and would block the picker.)
 *   Web    the browser's file chooser, through the same API.
 */
export type PickResult = { ok: true; jpeg: Uint8Array; bytes: number } | { ok: false; problem: AvatarProblem | 'cancelled' | 'no_access' | 'failed'; message: string };

const looksLikePermissionProblem = (e: unknown) => /permission|denied|not granted|E_MISSING_PERMISSION/i.test(e instanceof Error ? `${e.name} ${e.message}` : String(e));

/** A photo the person chose, still untouched and not uploaded. */
export interface PickedPhoto { uri: string; width: number; height: number }
export type PickOnly = { ok: true; photo: PickedPhoto } | { ok: false; problem: AvatarProblem | 'cancelled' | 'no_access' | 'failed'; message: string };

/** Step 1: choose a photo and check it (real type by its first bytes, size, dimensions). The next step is the crop editor, then cropToJpeg. */
export async function pickPhoto(): Promise<PickOnly> {
  let picked: ImagePicker.ImagePickerResult;
  try {
    picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: false, // our own crop editor does this, the same on every platform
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
  // and the image processor refuses anything that is not a decodable image.
  const head = await readHead(asset.uri).catch(() => null);
  const check = checkPickedImage({ bytes: asset.fileSize ?? 0, width: asset.width ?? null, height: asset.height ?? null, head, mimeType: asset.mimeType ?? null });
  if (!check.ok) return check;
  return { ok: true, photo: { uri: asset.uri, width: asset.width, height: asset.height } };
}

/**
 * Step 3 (after the person pressed Done): cuts the chosen area out of the picture, resizes it to `out` and re-encodes it as a JPEG no larger than
 * `maxBytes`. Re-encoding also removes location and other camera metadata. The crop rectangle comes from lib/cropMath (always inside the picture).
 */
export async function cropToJpeg(photo: PickedPhoto, rect: CropRect, out: { w: number; h: number }, maxBytes: number): Promise<PickResult> {
  try {
    const rendered = await ImageManipulator.ImageManipulator.manipulate(photo.uri)
      .crop({ originX: rect.originX, originY: rect.originY, width: rect.width, height: rect.height })
      .resize({ width: out.w, height: out.h })
      .renderAsync();
    // Smaller and smaller until it fits (it normally fits the first time; this only guards the rule).
    for (const quality of [AVATAR_QUALITY, 0.6, 0.4]) {
      const saved = await rendered.saveAsync({ format: ImageManipulator.SaveFormat.JPEG, compress: quality, base64: true });
      const jpeg = saved.base64 ? base64ToBytes(saved.base64) : await readBytes(saved.uri).catch(() => null);
      if (!jpeg || sniffImageType(jpeg) !== 'jpeg') return { ok: false, problem: 'type', message: PHOTO_MESSAGES.processFailed };
      if (jpeg.length <= maxBytes) return { ok: true, jpeg, bytes: jpeg.length };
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
