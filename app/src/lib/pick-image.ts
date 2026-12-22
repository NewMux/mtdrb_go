/** Takes or chooses one photograph with the system's own camera and picker. */

import * as ImagePicker from 'expo-image-picker';

import type { PickedImage } from '@/features/media';

/** null when the trainer backed out; 'denied' when the camera is not allowed. */
export async function pickImage(from: 'camera' | 'library'): Promise<PickedImage | 'denied' | null> {
  // The menu this was chosen from is still closing. iOS will not put one
  // screen up while another is going down: the picker would vanish at once.
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (from === 'camera') {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return 'denied';
  }
  // The library needs no permission: the system picker hands over only the
  // photo that was chosen. Enough quality to read a receipt or judge a photo by, and a tenth
  // of the size of the original.
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.6 };
  const result = from === 'camera'
    ? await ImagePicker.launchCameraAsync(options)
    : await ImagePicker.launchImageLibraryAsync(options);
  const asset = result.canceled ? undefined : result.assets[0];
  return asset ? { uri: asset.uri, mimeType: asset.mimeType } : null;
}
