// Renders question text with `inline code` support and preserved line breaks.
export default function RichText({ text, className = '' }: { text: string; className?: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <p className={`whitespace-pre-wrap leading-relaxed ${className}`}>
      {parts.map((p, i) =>
        p.startsWith('`') && p.endsWith('`') && p.length > 1 ? (
          <code key={i} className="rounded bg-neutral-100 px-1 py-0.5 font-mono text-[0.9em]">{p.slice(1, -1)}</code>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </p>
  );
}
