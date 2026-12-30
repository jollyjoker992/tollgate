import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { assertAttachable, isSpreadsheet, MAX_DOCS, MAX_TOTAL_DOC_CHARS, readDocument, worthWorkingOn, type DocFile } from '../lib/documents';
import { strings, useStrings, type Strings } from '../lib/i18n';
import { MAX_IMAGES, prepareImage } from '../lib/images';
import { isSendKey, useSettings } from '../lib/settings';
import type { Mode } from '../lib/types';
import { AttachIcon, CloseIcon, CodeIcon, FileIcon, GlobeIcon, ImageIcon, PlusIcon, SendIcon, StopIcon } from './Icons';

export interface ComposerHandle {
  focus: () => void;
  fill: (text: string) => void;
  addFiles: (files: Iterable<File>) => void;
}

interface Props {
  ref: Ref<ComposerHandle>;
  /** The chosen model; nothing can be sent without one. */
  model: string;
  /** Whether the chosen model can work on files with code (a file job). */
  canWorkOnFiles: boolean;
  /** Whether the chosen model can research on the web. */
  canResearch: boolean;
  /** Whether the user has a model that makes images. */
  canImage: boolean;
  busy: boolean;
  disabled: boolean;
  /** `job` is set when the documents go as real files to be worked on; `files` is then empty. */
  onSend: (text: string, images: string[], files: DocFile[], job: File[] | null, mode: Mode | null) => void;
  onStop: () => void;
  onProblem: (message: string) => void;
}

/** An attached document: the file itself, and its text if that could be read. */
interface Doc {
  name: string;
  text: string | null;
  file: File;
}

/** Files for a job travel inside the request, base64-encoded; this keeps the request within the gateway's limit. */
const MAX_JOB_BYTES = 12 * 1024 * 1024;

/** Bitmap images go to the model as images. SVG is text, so it is read like any other text file. */
const isPicture = (file: File): boolean => file.type.startsWith('image/') && file.type !== 'image/svg+xml';

export const sizeOf = (text: string, t: Strings): string => {
  const kb = text.length / 1024;
  return kb < 1 ? t.characters(text.length) : kb < 100 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
};
export const bytesOf = (n: number): string => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${(n / 1024).toFixed(n < 102_400 ? 1 : 0)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);

export function Composer({ ref, model, canWorkOnFiles, canResearch, canImage, busy, disabled, onSend, onStop, onProblem }: Props) {
  const t = useStrings();
  const { sendKey } = useSettings();
  const [text, setText] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [reading, setReading] = useState(0);
  /** The user's own choice for "work on files"; null follows the default for what is attached. */
  const [chosen, setChosen] = useState<boolean | null>(null);
  /** The way to send picked from the menu; it applies to the next message only. */
  const [picked, setPicked] = useState<Mode | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // What is attached right now, for limits checked while several files are still being read.
  const held = useRef({ images: 0, docs: 0, chars: 0, canWork: canWorkOnFiles });
  held.current = { images: images.length, docs: docs.length, chars: docs.reduce((sum, d) => sum + (d.text?.length ?? 0), 0), canWork: canWorkOnFiles };

  // Some files can only be worked on as files (too long to read, or not text at all).
  const mustWork = docs.some((d) => d.text === null);
  const work = docs.length > 0 && canWorkOnFiles && (mustWork || (chosen ?? docs.some((d) => isSpreadsheet(d.name))));
  const stuck = mustWork && !canWorkOnFiles; // such a file is attached, but the model was changed to one that cannot
  const tooBig = work && docs.reduce((sum, d) => sum + d.file.size, 0) > MAX_JOB_BYTES;

  const attached = images.length + docs.length > 0;
  // A picked mode only holds while it is still possible: the model may have been changed since.
  const mode: Mode | null = picked === 'research' && canResearch ? 'research' : picked === 'image' && canImage && !attached ? 'image' : null;

  // The menu closes on a click elsewhere or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const away = (e: MouseEvent) => { if (!menu.current?.contains(e.target as Node)) setMenuOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [menuOpen]);
  const pick = (next: Mode) => {
    setPicked(next);
    setMenuOpen(false);
    area.current?.focus();
  };

  // Grow with the text, up to a limit set in CSS.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const addFiles = useCallback(
    async (files: Iterable<File>) => {
      setPicked((current) => (current === 'image' ? null : current)); // a picture is made from words alone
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
            continue;
          }
          if (held.current.docs >= MAX_DOCS) throw new Error(t.tooManyFiles(MAX_DOCS));
          await assertAttachable(file); // programs and the like are refused whatever the model
          let read: string | null;
          try {
            read = (await readDocument(file)).text;
            if (held.current.chars + read.length > MAX_TOTAL_DOC_CHARS) read = null;
          } catch (e) {
            // Not readable as text (too long, or a kind with no text). It can still be worked on as a file.
            if (!held.current.canWork || !worthWorkingOn(file.name)) throw e;
            read = null;
          }
          if (read === null && !held.current.canWork) throw new Error(t.needsClaude(file.name));
          held.current.docs++;
          held.current.chars += read?.length ?? 0;
          setDocs((current) => [...current, { name: file.name || t.thatFile, text: read, file }]);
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

  const ready = !busy && !disabled && reading === 0 && Boolean(model) && !stuck && !tooBig && (mode ? text.trim().length > 0 : text.trim().length > 0 || images.length > 0 || docs.length > 0);
  const submit = () => {
    if (stuck) return onProblem(t.needsClaude(docs.find((d) => d.text === null)!.name));
    if (tooBig) return onProblem(t.jobTooBig);
    if (!ready) return;
    if (work) onSend(text.trim(), images, [], docs.map((d) => d.file), mode);
    else onSend(text.trim(), images, docs.map((d) => ({ name: d.name, text: d.text! })), null, mode);
    setPicked(null);
    setText('');
    setImages([]);
    setDocs([]);
    setChosen(null);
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
              <span className="doc-size">{work || doc.text === null ? bytesOf(doc.file.size) : sizeOf(doc.text, t)}</span>
              <button type="button" aria-label={t.remove(doc.name)} onClick={() => setDocs((current) => current.filter((_, j) => j !== i))}><CloseIcon /></button>
            </div>
          ))}
          {reading > 0 && <div className="attachment doc reading" role="status">{t.reading(reading)}</div>}
        </div>
      )}
      {work && <p className="work-hint" role="note">{t.workOnFilesHint}</p>}
      <textarea
        ref={area}
        value={text}
        rows={1}
        placeholder={mode === 'image' ? t.imagePlaceholder : mode === 'research' ? t.researchPlaceholder : t.messagePlaceholder}
        autoFocus={!window.matchMedia('(pointer: coarse)').matches}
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
        <div className="add" ref={menu}>
          <button type="button" className="pill round" data-action="add" onClick={() => setMenuOpen((open) => !open)} aria-label={t.addMenu} title={t.addMenu} aria-haspopup="menu" aria-expanded={menuOpen}><PlusIcon /></button>
          {menuOpen && (
            <div className="add-menu" role="menu">
              <button type="button" role="menuitem" data-item="attach" disabled={mode === 'image'} onClick={() => { setMenuOpen(false); picker.current?.click(); }}>
                <AttachIcon /><span><b>{t.attachFiles}</b><small>{t.attachHint}</small></span>
              </button>
              <button type="button" role="menuitem" data-item="research" disabled={!canResearch} onClick={() => pick('research')}>
                <GlobeIcon /><span><b>{t.deepResearch}</b><small>{canResearch ? t.deepResearchHint : t.needsClaudeModel}</small></span>
              </button>
              {canImage && (
                <button type="button" role="menuitem" data-item="image" disabled={attached} onClick={() => pick('image')}>
                  <ImageIcon /><span><b>{t.createImage}</b><small>{attached ? t.imageNoAttachments : t.createImageHint}</small></span>
                </button>
              )}
            </div>
          )}
        </div>
        {mode && (
          <button type="button" className="pill toggle on" data-mode={mode} onClick={() => setPicked(null)} title={t.turnOff(mode === 'image' ? t.createImage : t.deepResearch)} aria-label={t.turnOff(mode === 'image' ? t.createImage : t.deepResearch)}>
            {mode === 'image' ? <ImageIcon /> : <GlobeIcon />}<span>{mode === 'image' ? t.createImage : t.deepResearch}</span><CloseIcon />
          </button>
        )}
        {docs.length > 0 && canWorkOnFiles && (
          <button type="button" className={`pill toggle${work ? ' on' : ''}`} data-action="work-on-files" aria-pressed={work} disabled={mustWork} title={t.workOnFilesHint} onClick={() => setChosen(!work)}>
            <CodeIcon /><span>{t.workOnFiles}</span>
          </button>
        )}
        <span className="spacer" />
        {busy ? (
          <button type="button" className="pill send" onClick={onStop} data-action="stop" aria-label={t.stop} title={t.stopHint}><StopIcon /><span>{t.stop}</span></button>
        ) : (
          <button type="submit" className="pill send" data-action="send" disabled={!ready} aria-label={t.send} title={t.send}><SendIcon /><span>{t.send}</span></button>
        )}
      </div>
    </form>
  );
}
