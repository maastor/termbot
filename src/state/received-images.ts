import type { Attachment, Message } from '../api/types.js';
import { decodeJpeg, scale, type Pixels } from '../browser/render.js';
import { sanitizeInline } from '../term/width.js';
import { saveLocal } from './file-transfer.js';
import { activeThread, type Model, type Overlay } from './model.js';
import { errText, run, toast, type Ctx } from './update.js';

type ImageRef = Pick<Attachment, 'name' | 'id' | 'dataUrl'>;
type Preview = { index: number; image: ImageRef; description: string; pixels?: Pixels };
const previews = new WeakMap<Message, Preview>();
const maxBytes = 10 * 1024 * 1024;

// Browser tool screenshots live on the card, not in the message attachments.
export function messageImages(message: Message): ImageRef[] {
  const images: ImageRef[] = message.attachments?.filter(a => a.type === 'image') ?? [];
  const cards = message.role === 'tool' ? message.meta?.images : undefined;
  if (Array.isArray(cards)) {
    for (const image of cards) if (typeof image?.dataUrl === 'string') images.push(image);
  }
  return images;
}

const imageName = (image: ImageRef) => sanitizeInline(String(image.name || 'image'));
const sameImage = (a: ImageRef, b?: ImageRef) => !!b && a.dataUrl === b.dataUrl && a.id === b.id && a.name === b.name;

export function imagePreview(message: Message) {
  const preview = previews.get(message);
  return preview && sameImage(preview.image, messageImages(message)[preview.index]) ? preview : undefined;
}

function imageSource(image: ImageRef): { id: string } | { inline: string } | null {
  const url = image.dataUrl;
  if (url === undefined) return image.id && /^[A-Za-z0-9_-]{8,40}$/.test(image.id) ? { id: image.id } : null;
  if (typeof url !== 'string') return null;
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(url)) return { inline: url };
  const id = /^\/api\/attachments\/([A-Za-z0-9_-]{8,40})$/.exec(url)?.[1];
  return id && (!image.id || image.id === id) ? { id } : null;
}

function inlineImage(url: string) {
  if (url.length > Math.ceil(maxBytes / 3) * 4 + 64) throw new Error('Image exceeds 10 MB.');
  const dataUrl = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(url);
  if (!dataUrl) throw new Error('Expected a Maestro image attachment.');
  return { mime: dataUrl[1].toLowerCase(), data: Buffer.from(dataUrl[2], 'base64') };
}

function validImage(mime: string, data: Buffer) {
  if (!data.length || data.length > maxBytes) return false;
  if (mime === 'image/jpeg') return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (mime === 'image/png') return data.length >= 8 && data.subarray(0, 4).toString('latin1') === '\x89PNG';
  if (mime === 'image/gif') return data.length >= 6 && data.subarray(0, 4).toString('latin1') === 'GIF8';
  return mime === 'image/webp' && data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP';
}

function previewImage(image: ImageRef, index: number, mime: string, data: Buffer): Preview {
  const description = `${mime.slice(6).toUpperCase()} · ${data.length} bytes`;
  if (mime === 'image/jpeg') {
    try {
      const source = decodeJpeg(data);
      const factor = Math.min(72 / source.w, 24 / source.h);
      const pixels = scale(source, source.w * factor, source.h * factor);
      return { index, image, description: `${description} · ${source.w}x${source.h}`, pixels };
    } catch { /* The original is still available to save. */ }
  }
  return { index, image, description: `${description} · s save to view locally` };
}

export function receivedImage(m: Model, ctx: Ctx, action: 'inspect-image' | 'save-image', selected: () => string | undefined, reveal: (id: string) => void) {
  const agentId = m.openId, thread = activeThread(m), url = m.conn.url, id = selected();
  if (!agentId || !thread || !id) return toast(m, 'Select a message with [ or ] first.');
  const current = () => m.threads[thread]?.messages.find(x => x.id === id && x.agentId === agentId && x.threadId === thread);
  const message = current();
  if (!message) return toast(m, 'Message changed. Select it again.');
  const images = messageImages(message).map(({ name, dataUrl, id }) => ({ name, dataUrl, id }));
  if (!images.length) return toast(m, 'No images on this message.');
  const pick = (index: number) => {
    const image = images[index];
    const owns = () => ctx.current?.() !== false && m.view === 'chat' && m.focus === 'chat' && m.conn.url === url
      && m.openId === agentId && m.agents.some(a => a.id === agentId) && activeThread(m) === thread && current() === message && selected() === id
      && sameImage(image, messageImages(message)[index]);
    if (!owns()) return toast(m, 'Image changed. Select it again.');
    const source = imageSource(image);
    if (!source) return toast(m, 'Not a Maestro image attachment.', 'error');
    const read = async () => {
      const file = 'id' in source ? await ctx.api.attachment(source.id) : inlineImage(source.inline);
      if (!validImage(file.mime, file.data)) throw new Error('Invalid or unsupported image.');
      return file;
    };
    if (action === 'save-image') {
      return saveLocal(m, ctx, `Save image · ${imageName(image)}`, owns, async () => (await read()).data);
    }
    if (imagePreview(message)?.index === index) { previews.delete(message); return; }
    const loading: Overlay = { kind: 'detail', title: 'Loading image', text: 'Esc cancels the preview.', scroll: 0 };
    m.overlays.push(loading);
    const finish = () => {
      if (m.overlays.at(-1) !== loading) return false;
      m.overlays.pop();
      return owns();
    };
    run(ctx, read(), (_, file) => {
      if (!finish()) return;
      previews.set(message, previewImage(image, index, file.mime, file.data));
      reveal(id);
    }, (_, error) => { if (finish()) toast(m, errText(error), 'error'); });
  };
  if (images.length === 1) return pick(0);
  m.overlays.push({
    kind: 'picker', title: action === 'save-image' ? 'Save image' : 'Inspect image', idx: imagePreview(message)?.index ?? 0,
    items: images.map((image, index) => ({ label: `${index + 1}. ${imageName(image)}`, value: String(index) })),
    pick: value => pick(Number(value)),
  });
}
