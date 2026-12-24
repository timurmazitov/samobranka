import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface ReleaseNotesProps {
  /** Markdown release body from the updater manifest (GitHub release notes). */
  body: string;
}

/**
 * Renders the updater manifest's release notes as Markdown inside the update
 * dialog. Raw HTML is not rendered (react-markdown default), and links open
 * in the system browser through the project's `target="_blank"` pattern.
 */
export function ReleaseNotes({ body }: ReleaseNotesProps) {
  return (
    <div className="bg-muted rounded-lg p-3 max-h-40 overflow-y-auto">
      <div className="prose prose-sm dark:prose-invert max-w-none text-sm text-foreground dark:text-gray-300 prose-p:my-1.5 prose-headings:mt-2 prose-headings:mb-1 prose-h2:text-base prose-h3:text-sm prose-ul:my-1.5 prose-li:my-0.5 prose-a:text-primary dark:prose-a:text-[#48A0C7] prose-code:before:content-none prose-code:after:content-none">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ node, ...props }) => (
              <a {...props} target="_blank" rel="noopener noreferrer" className="underline" />
            ),
          }}
        >
          {body}
        </ReactMarkdown>
      </div>
    </div>
  );
}
