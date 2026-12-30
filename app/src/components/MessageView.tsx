import { memo, useEffect, useRef, useState } from 'react';
import type { DocFile } from '../lib/documents';
import { useStrings } from '../lib/i18n';
import { isSendKey, useSettings } from '../lib/settings';
import type { ChatMessage } from '../lib/types';
import { sizeOf } from './Composer';
import { EditIcon, FileIcon, RetryIcon } from './Icons';
import { CopyButton, Markdown } from './Markdown';

interface Props {
  message: ChatMessage;
  isLast: boolean;
  busy: boolean;
  onRetry: () => void;
  onEdit: (key: string, text: string) => void;
  onZoom: (url: string) => void;
  onOpenFile: (file: DocFile) => void;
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

export const MessageView = memo(function MessageView({ message, isLast, busy, onRetry, onEdit, onZoom, onOpenFile }: Props) {
  const t = useStrings();
  const [editing, setEditing] = useState(false);

  if (message.role === 'user') {
    return (
      <article className="msg user" aria-label={t.you}>
        <Images message={message} onZoom={onZoom} />
        <Files files={message.files} onOpen={onOpenFile} />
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
      {message.text ? <Markdown text={message.text} /> : streaming && <div className="thinking" aria-label={t.writing}><i /><i /><i /></div>}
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
