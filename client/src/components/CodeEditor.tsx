import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { java } from '@codemirror/lang-java';
import { cpp } from '@codemirror/lang-cpp';
import type { Language } from '../types';

const EXT = { javascript: javascript(), python: python(), java: java(), cpp: cpp() };

export const LANGUAGE_LABEL: Record<Language, string> = {
  javascript: 'JavaScript',
  python: 'Python',
  java: 'Java',
  cpp: 'C++',
};

export default function CodeEditor({ value, onChange, language, height = '360px', readOnly = false }: {
  value: string;
  onChange?: (v: string) => void;
  language: Language;
  height?: string;
  readOnly?: boolean;
}) {
  return (
    <div className="overflow-hidden rounded-md border border-neutral-300">
      <CodeMirror
        value={value}
        height={height}
        theme="light"
        readOnly={readOnly}
        extensions={[EXT[language] ?? EXT.javascript]}
        onChange={onChange}
        basicSetup={{ foldGutter: false, highlightActiveLine: !readOnly }}
      />
    </div>
  );
}
