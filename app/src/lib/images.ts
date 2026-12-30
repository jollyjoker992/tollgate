import { strings } from './i18n';

/** Longest side sent to a model. Larger images cost more and are scaled down by vendors anyway. */
const MAX_SIDE = 1568;
const KEEP_AS_IS_BYTES = 400_000;
export const MAX_IMAGES = 6;

const readDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(strings().fileUnreadable));
    reader.readAsDataURL(blob);
  });

/** Scales an image for sending. Returns a data URL, or throws if the file is not an image. */
export async function prepareImage(file: File): Promise<string> {
  const t = strings();
  if (!file.type.startsWith('image/')) throw new Error(t.notAnImage(file.name || t.thatFile));
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(t.imageUnopenable(file.name || t.thatFile));
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const direct = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type);
  if (scale === 1 && direct && file.size <= KEEP_AS_IS_BYTES) {
    bitmap.close();
    return readDataUrl(file);
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff'; // JPEG has no transparency
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.86);
}
