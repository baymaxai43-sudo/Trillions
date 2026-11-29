import { Alert } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';

/** A photo ready to send: a local uri for the thumbnail plus a resized JPEG as base64 for the model. */
export type Photo = { uri: string; mime: 'image/jpeg'; data: string; width: number; height: number };

export const MAX_PHOTOS = 4;
const MAX_SIDE = 1600;
const MAX_B64 = 6_500_000; // ~4.8 MB of JPEG; the API caps each photo at 7 MB of base64

async function prepare(asset: ImagePicker.ImagePickerAsset): Promise<Photo | null> {
  const big = Math.max(asset.width || 0, asset.height || 0);
  const resize = big > MAX_SIDE ? [{ resize: asset.width >= asset.height ? { width: MAX_SIDE } : { height: MAX_SIDE } }] : [];
  for (const compress of [0.7, 0.5, 0.35]) {
    const r = await ImageManipulator.manipulateAsync(asset.uri, resize, { compress, format: ImageManipulator.SaveFormat.JPEG, base64: true });
    if (r.base64 && r.base64.length <= MAX_B64) return { uri: r.uri, mime: 'image/jpeg', data: r.base64, width: r.width, height: r.height };
  }
  return null;
}

/** Opens the camera or the photo library. Returns the prepared photos (empty if cancelled). */
export async function pickPhotos(source: 'camera' | 'library', room: number): Promise<Photo[]> {
  if (room <= 0) {
    Alert.alert('Photos', `You can attach up to ${MAX_PHOTOS} photos.`);
    return [];
  }
  const perm = source === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    Alert.alert(source === 'camera' ? 'Camera' : 'Photos', `Allow TRILLION to use your ${source === 'camera' ? 'camera' : 'photos'} in Settings to attach images.`);
    return [];
  }
  const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1, exif: false };
  const res =
    source === 'camera'
      ? await ImagePicker.launchCameraAsync(opts)
      : await ImagePicker.launchImageLibraryAsync({ ...opts, allowsMultipleSelection: room > 1, selectionLimit: room });
  if (res.canceled || !res.assets?.length) return [];
  const out: Photo[] = [];
  for (const a of res.assets.slice(0, room)) {
    const p = await prepare(a).catch(() => null);
    if (p) out.push(p);
  }
  if (out.length < Math.min(res.assets.length, room)) Alert.alert('Photos', 'One photo was too large to send and was skipped.');
  return out;
}
