/** The kinds of picture that agents take. */
export const PICTURES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
/** Agents make larger ones smaller themselves, after a slow way from a phone. */
const SIDE = 2000;
const HEAVY = 1_500_000;

export const isPicture = (file: File) =>
  PICTURES.includes(file.type) || /^image\/hei[cf]$/.test(file.type) || /\.hei[cf]$/i.test(file.name);

const encoded = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** Read a picture for a message: smaller when it is a photo, and never in Apple's own format, which agents cannot open. */
export async function readPicture(file: File): Promise<{ mime: string; data: string } | undefined> {
  const known = PICTURES.includes(file.type);
  const same = async () => ({ mime: file.type, data: await encoded(file) });
  if (known && file.size < HEAVY) return same();
  // Smaller, a moving picture would stand still.
  if (file.type === "image/gif") return same();
  const picture = await createImageBitmap(file).catch(() => undefined);
  if (!picture) return known ? same() : undefined;
  const scale = Math.min(1, SIDE / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  const paint = canvas.getContext("2d")!;
  // What is see-through would come out black.
  paint.fillStyle = "#fff";
  paint.fillRect(0, 0, canvas.width, canvas.height);
  paint.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const smaller = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
  return smaller && (!known || smaller.size < file.size) ? { mime: "image/jpeg", data: await encoded(smaller) } : same();
}
