import { memo, useEffect, useRef, useState } from 'react';
import type { DocFile } from '../lib/documents';
import { useStrings } from '../lib/i18n';
import { isSendKey, useSettings } from '../lib/settings';
import type { ChatMessage, OutputFile } from '../lib/types';
import { bytesOf, sizeOf } from './Composer';
import { DownloadIcon, EditIcon, FileIcon, RetryIcon } from './Icons';
import { CopyButton, Markdown } from './Markdown';

interface Props {
  message: ChatMessage;
  isLast: boolean;
  busy: boolean;
  onRetry: () => void;
  onEdit: (key: string, text: string) => void;
  onZoom: (url: string) => void;
  onOpenFile: (file: DocFile) => void;
  onDownload: (file: OutputFile) => void;
}

function Files({ files, onOpen }: { files: DocFile[]; onOpen: (file: DocFile) => void }) {
  const t = useStrings();
  if (!files.length) return null;
  return (
    <div className="files">
      {files.map((file, i) => (
        <button type="button" key={i} className="file-chip" onClick={() => onOpen(file)} title={t.viewFile(file.name)}>
          <FileIcon />
          <span className="doc-name">{file.name}</span>
          <span className="doc-size">{sizeOf(file.text, t)}</span>
        </button>
      ))}
    </div>
  );
}

function Images({ message, onZoom }: { message: ChatMessage; onZoom: (url: string) => void }) {
  const t = useStrings();
  if (!message.images.length && !message.lostImages) return null;
  return (
    <div className="images">
      {message.images.map((url, i) => (
        <button type="button" key={i} className="image" onClick={() => onZoom(url)} aria-label={t.viewImage}>
          <img src={url} alt="" loading="lazy" />
        </button>
      ))}
      {message.lostImages > 0 && (
        <span className="lost">{t.lostImages(message.lostImages)}</span>
      )}
    </div>
  );
}

function Editor({ initial, onSave, onCancel }: { initial: string; onSave: (text: string) => void; onCancel: () => void }) {
  const t = useStrings();
  const { sendKey } = useSettings();
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  return (
    <div className="editor">
      <textarea
        ref={ref}
        value={text}
        rows={1}
        autoFocus
        aria-label={t.editMessage}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
          if (isSendKey(e, sendKey) && text.trim()) {
            e.preventDefault();
            onSave(text.trim());
          }
        }}
      />
      <div className="editor-actions">
        <span className="hint">{t.editHint}</span>
        <button type="button" onClick={onCancel}>{t.cancel}</button>
        <button type="button" className="primary" disabled={!text.trim()} onClick={() => onSave(text.trim())}>{t.send}</button>
      </div>
    </div>
  );
}

export const MessageView = memo(function MessageView({ message, isLast, busy, onRetry, onEdit, onZoom, onOpenFile, onDownload }: Props) {
  const t = useStrings();
  const [editing, setEditing] = useState(false);

  if (message.role === 'user') {
    return (
      <article className="msg user" aria-label={t.you}>
        <Images message={message} onZoom={onZoom} />
        <Files files={message.files} onOpen={onOpenFile} />
        {message.sent && message.sent.length > 0 && (
          <div className="files">
            {message.sent.map((file, i) => (
              <span className="file-chip sent" key={i}>
                <FileIcon />
                <span className="doc-name">{file.name}</span>
                <span className="doc-size">{bytesOf(file.size)}</span>
              </span>
            ))}
          </div>
        )}
        {editing ? (
          <Editor initial={message.text} onCancel={() => setEditing(false)} onSave={(text) => { setEditing(false); onEdit(message.key, text); }} />
        ) : (
          <>
            {message.text && <div className="bubble">{message.text}</div>}
            <div className="actions">
              {message.text && <CopyButton text={() => message.text} label={t.copyMessage} />}
              {!busy && message.text && (
                <button type="button" className="ghost" data-action="edit" onClick={() => setEditing(true)} aria-label={t.editMessage} title={t.editMessage}><EditIcon /></button>
              )}
            </div>
          </>
        )}
      </article>
    );
  }

  const streaming = message.state === 'streaming';
  return (
    <article className={`msg assistant${streaming ? ' streaming' : ''}`} aria-label={t.assistant} aria-busy={streaming}>
      {message.steps && message.steps.length > 0 && (
        <details className="steps" open>
          <summary>{t.stepsTaken(message.steps.length)}</summary>
          <ol>
            {message.steps.map((step, i) => <li key={i}><Markdown text={step} /></li>)}
          </ol>
        </details>
      )}
      {message.text && <Markdown text={message.text} />}
      {streaming && (message.working || !message.text) && (
        <div className="thinking" role="status" aria-label={message.working ? t.busyWith[message.working] : t.writing}>
          <i /><i /><i />
          {message.working && <span>{t.busyWith[message.working]}</span>}
        </div>
      )}
      {message.sources && message.sources.length > 0 && (
        <div className="sources">
          <h4>{t.sources}</h4>
          <ol>
            {message.sources.map((source, i) => (
              <li key={i}>
                <a href={source.url} target="_blank" rel="noopener noreferrer nofollow">{source.title}</a>
                <span>{new URL(source.url).hostname.replace(/^www\./, '')}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {message.outputs && message.outputs.length > 0 && (
        <div className="outputs">
          {message.outputs.map((file, i) => (
            <button type="button" className="file-chip output" key={i} onClick={() => onDownload(file)} title={t.download(file.name)} aria-label={t.download(file.name)}>
              <FileIcon />
              <span className="doc-name">{file.name}</span>
              <DownloadIcon />
            </button>
          ))}
        </div>
      )}
      <Images message={message} onZoom={onZoom} />
      {message.state === 'stopped' && <p className="note">{message.text ? t.stopped : t.stoppedEmpty}</p>}
      {message.state === 'error' && (
        <div className="failure" role="alert">
          <span>{message.error}</span>
          <button type="button" onClick={onRetry}>{t.tryAgain}</button>
        </div>
      )}
      {!streaming && message.state !== 'error' && (
        <div className="actions">
          {message.text && <CopyButton text={() => message.text} label={t.copyReply} />}
          {isLast && !busy && (
            <button type="button" className="ghost" data-action="retry" onClick={onRetry} aria-label={t.tryAgain} title={t.tryAgain}><RetryIcon /></button>
          )}
          {message.model && <span className="model-tag">{message.model.split('/').pop()}</span>}
        </div>
      )}
    </article>
  );
});
