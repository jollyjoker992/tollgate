import { isValidElement, memo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { useStrings } from '../lib/i18n';
import { CheckIcon, CopyIcon } from './Icons';

/** A button that copies text and briefly confirms it. */
export function CopyButton({ text, label, className = 'ghost' }: { text: () => string; label: string; className?: string }) {
  const t = useStrings();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard access refused: nothing to confirm.
    }
  };
  return (
    <button type="button" className={className} onClick={copy} aria-label={copied ? t.copied : label} title={copied ? t.copied : label}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}

function languageOf(children: ReactNode): string {
  const code = Array.isArray(children) ? children[0] : children;
  const className = isValidElement<{ className?: string }>(code) ? (code.props.className ?? '') : '';
  return /language-([\w+#.-]+)/.exec(className)?.[1] ?? '';
}

function CodeBlock({ children }: ComponentProps<'pre'>) {
  const t = useStrings();
  const ref = useRef<HTMLPreElement>(null);
  return (
    <div className="code">
      <div className="code-head">
        <span>{languageOf(children) || t.plainText}</span>
        <CopyButton text={() => ref.current?.innerText ?? ''} label={t.copyCode} />
      </div>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

const components = {
  pre: CodeBlock,
  // Model output is untrusted: links open elsewhere and tell the target nothing.
  a: ({ children, href }: ComponentProps<'a'>) => (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
  table: ({ children }: ComponentProps<'table'>) => (
    <div className="table-scroll">
      <table>{children}</table>
    </div>
  ),
};

/**
 * Renders model output. react-markdown builds elements from the text and
 * never inserts raw HTML, so markup in a reply cannot run on the page.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false }]]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
