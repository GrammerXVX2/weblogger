import { useMemo } from "react";

const escapeHtml = (s: string) =>
  s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] as string);

function highlight(text: string): string {
  let pretty = text;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return escapeHtml(text);
  }
  return escapeHtml(pretty).replace(
    /("(\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+\-]?\d+)?)/g,
    (m) => {
      let cls = "j-num";
      if (/^"/.test(m)) cls = /:$/.test(m) ? "j-key" : "j-str";
      else if (/true|false/.test(m)) cls = "j-bool";
      else if (/null/.test(m)) cls = "j-null";
      return `<span class="${cls}">${m}</span>`;
    },
  );
}

export function JsonView({ text }: { text: string }) {
  const html = useMemo(() => (text ? highlight(text) : '<span class="j-punct">(пусто)</span>'), [text]);
  return (
    <pre
      className="m-0 max-h-[46vh] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border-subtle bg-bg-inset p-3 font-mono text-[12.5px] leading-[1.4]"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
