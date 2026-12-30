import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { MAX_DOCS, MAX_TOTAL_DOC_CHARS, readDocument, type DocFile } from '../lib/documents';
import { strings, useStrings, type Strings } from '../lib/i18n';
import { MAX_IMAGES, prepareImage } from '../lib/images';
import { isSendKey, useSettings } from '../lib/settings';
import type { Model } from '../lib/types';
import { AttachIcon, CloseIcon, FileIcon, SendIcon, StopIcon } from './Icons';

export interface ComposerHandle {
  focus: () => void;
  fill: (text: string) => void;
  addFiles: (files: Iterable<File>) => void;
}

interface Props {
  ref: Ref<ComposerHandle>;
  models: Model[];
  model: string;
  busy: boolean;
  disabled: boolean;
  onModel: (id: string) => void;
  onSend: (text: string, images: string[], files: DocFile[]) => void;
  onStop: () => void;
  onProblem: (message: string) => void;
}

/** Bitmap images go to the model as images. SVG is text, so it is read like any other text file. */
const isPicture = (file: File): boolean => file.type.startsWith('image/') && file.type !== 'image/svg+xml';

export const sizeOf = (text: string, t: Strings): string => {
  const kb = text.length / 1024;
  return kb < 1 ? t.characters(text.length) : kb < 100 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
};

export function Composer({ ref, models, model, busy, disabled, onModel, onSend, onStop, onProblem }: Props) {
  const t = useStrings();
  const { sendKey } = useSettings();
  const [text, setText] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [docs, setDocs] = useState<DocFile[]>([]);
  const [reading, setReading] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // What is attached right now, for limits checked while several files are still being read.
  const held = useRef({ images: 0, docs: 0, chars: 0 });
  held.current = { images: images.length, docs: docs.length, chars: docs.reduce((sum, d) => sum + d.text.length, 0) };

  // Grow with the text, up to a limit set in CSS.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const addFiles = useCallback(
    async (files: Iterable<File>) => {
      const problems: string[] = [];
      const t = strings(); // the language at the moment the files are added
      for (const file of files) {
        setReading((n) => n + 1);
        try {
          if (isPicture(file)) {
            if (held.current.images >= MAX_IMAGES) throw new Error(t.tooManyImages(MAX_IMAGES));
            const url = await prepareImage(file);
            held.current.images++;
            setImages((current) => [...current, url]);
          } else {
            if (held.current.docs >= MAX_DOCS) throw new Error(t.tooManyFiles(MAX_DOCS));
            const doc = await readDocument(file);
            if (held.current.chars + doc.text.length > MAX_TOTAL_DOC_CHARS) {
              throw new Error(t.wouldBeTooLong(doc.name));
            }
            held.current.docs++;
            held.current.chars += doc.text.length;
            setDocs((current) => [...current, doc]);
          }
        } catch (e) {
          problems.push(e instanceof Error && e.message ? e.message : t.couldNotAttach(file.name || t.thatFile));
        } finally {
          setReading((n) => n - 1);
        }
      }
      if (problems.length) onProblem([...new Set(problems)].join(' '));
    },
    [onProblem],
  );

  useImperativeHandle(ref, () => ({
    focus: () => area.current?.focus(),
    fill: (value) => {
      setText(value);
      area.current?.focus();
    },
    addFiles,
  }), [addFiles]);

  const ready = !busy && !disabled && reading === 0 && Boolean(model) && (text.trim().length > 0 || images.length > 0 || docs.length > 0);
  const submit = () => {
    if (!ready) return;
    onSend(text.trim(), images, docs);
    setText('');
    setImages([]);
    setDocs([]);
  };

  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {(images.length > 0 || docs.length > 0 || reading > 0) && (
        <div className="attachments">
          {images.map((url, i) => (
            <div className="attachment" key={`i${i}`}>
              <img src={url} alt={t.imageNumber(i + 1)} />
              <button type="button" aria-label={t.removeImage(i + 1)} onClick={() => setImages((current) => current.filter((_, j) => j !== i))}><CloseIcon /></button>
            </div>
          ))}
          {docs.map((doc, i) => (
            <div className="attachment doc" key={`d${i}`}>
              <FileIcon />
              <span className="doc-name" title={doc.name}>{doc.name}</span>
              <span className="doc-size">{sizeOf(doc.text, t)}</span>
              <button type="button" aria-label={t.remove(doc.name)} onClick={() => setDocs((current) => current.filter((_, j) => j !== i))}><CloseIcon /></button>
            </div>
          ))}
          {reading > 0 && <div className="attachment doc reading" role="status">{t.reading(reading)}</div>}
        </div>
      )}
      <textarea
        ref={area}
        value={text}
        rows={1}
        placeholder={t.messagePlaceholder}
        aria-label={t.message}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          // A pasted file or screenshot is attached; pasted text goes into the box as usual.
          if (e.clipboardData.files.length) {
            e.preventDefault();
            void addFiles([...e.clipboardData.files]);
          }
        }}
        onKeyDown={(e) => {
          // Which key sends is the user's choice; never while an input method is composing.
          if (isSendKey(e, sendKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="composer-bar">
        <input ref={picker} type="file" multiple hidden onChange={(e) => { void addFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
        <button type="button" className="ghost" onClick={() => picker.current?.click()} aria-label={t.attachFiles} title={t.attachFiles}><AttachIcon /></button>
        <select className="model" value={model} onChange={(e) => onModel(e.target.value)} aria-label={t.model} disabled={busy || !models.length}>
          {!models.length && <option value="">{t.noModelsShort}</option>}
          {models.map((m) => <option key={m.id} value={m.id}>{m.id.split('/').pop()}</option>)}
        </select>
        <span className="spacer" />
        {busy ? (
          <button type="button" className="send" onClick={onStop} data-action="stop" aria-label={t.stop} title={t.stopHint}><StopIcon /></button>
        ) : (
          <button type="submit" className="send" data-action="send" disabled={!ready} aria-label={t.send} title={t.send}><SendIcon /></button>
        )}
      </div>
    </form>
  );
}
