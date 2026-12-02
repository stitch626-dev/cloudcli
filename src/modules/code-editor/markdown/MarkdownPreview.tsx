import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import type { Components } from 'react-markdown';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { PluggableList } from 'unified';

import type { MarkdownPreviewSource } from '@/shared/types';
import { Dialog, DialogContent } from '@/shared/ui';
import { getPreviewKind } from '@/modules/code-editor/utils/previewableFile';
import { createPreviewImages } from '@/modules/code-editor/markdown/createPreviewImages';
import { MarkdownProjectImage } from '@/modules/code-editor/markdown/MarkdownProjectImage';
import { rehypePreviewHtml } from '@/modules/code-editor/markdown/rehypePreviewHtml';
import MarkdownCodeBlock from '@/modules/code-editor/markdown/MarkdownCodeBlock';

type MarkdownPreviewProps = {
  content: string;
  source?: MarkdownPreviewSource;
};

const markdownPreviewComponents: Components = {
  code: MarkdownCodeBlock,
  // MarkdownCodeBlock renders its own highlighted <pre>; passthrough prevents a
  // second Typography-styled <pre> shell from framing it.
  pre: ({ children }) => <>{children}</>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-4 border-gray-300 pl-4 italic text-gray-600 dark:border-gray-600 dark:text-gray-400">
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="min-w-full border-collapse border border-gray-200 dark:border-gray-700">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-gray-50 dark:bg-gray-800">{children}</thead>,
  th: ({ children }) => (
    <th className="border border-gray-200 px-3 py-2 text-left text-sm font-semibold dark:border-gray-700">{children}</th>
  ),
  td: ({ children }) => (
    <td className="border border-gray-200 px-3 py-2 align-top text-sm dark:border-gray-700">{children}</td>
  ),
};

/** Used by the prd-editor module, and by CodeEditorSurface inside code-editor, to render markdown source as formatted preview output. */
export default function MarkdownPreview({ content, source }: MarkdownPreviewProps) {
  const remarkPlugins = useMemo<PluggableList>(() => [remarkGfm, [remarkMath, { singleDollarTextMath: false }]], []);
  const previewId = useId();
  const rehypePlugins = useMemo<PluggableList>(() => [[rehypePreviewHtml, `md-preview-${previewId}-`], rehypeKatex], [previewId]);

  const { t } = useTranslation('codeEditor');
  const { filePath, projectId, projectPath } = source ?? {};
  const images = useMemo(() => filePath && projectId
    ? createPreviewImages({ filePath, projectPath, projectId }) : null, [filePath, projectPath, projectId]);
  useEffect(() => () => images?.dispose(), [images]);
  // The dialog retains the clicked target while the document stays at its reading position.
  const [expanded, setExpanded] = useState<{ path: string; fragment: string; owner: typeof images } | null>(null);

  const components = useMemo<Components>(() => ({
    ...markdownPreviewComponents,
    img: ({ src, alt, title, width, height }) => {
      const attrs = { alt, title, width, height };
      if (src && /^(?:https?:\/\/|\/\/)/i.test(src)) return <img {...attrs} src={src} loading="lazy" />;
      const asset = src && images?.resolve(src);
      // Small authored thumbnails get enough pixels for a 2x display; ordinary Markdown images
      // retain a document-width preview. Percentages have no fixed CSS pixel size.
      const pixelWidth = /^\d+$/.test(String(width)) ? Number(width) : 0;
      const thumbnailWidth = pixelWidth > 0 && pixelWidth <= 128 ? 256 : 960;
      return asset && images
        ? <MarkdownProjectImage {...attrs} {...asset} thumbnailWidth={thumbnailWidth} load={images.load} />
        : <span>{alt || src}</span>;
    },
    a: (props) => {
      const { href, children, title } = props;
      const asset = href && images?.resolve(href);
      if (asset && getPreviewKind(asset.path) === 'image') {
        return <button type="button" title={title} aria-haspopup="dialog"
          className="max-w-full cursor-zoom-in break-all text-left text-blue-600 hover:underline dark:text-blue-400"
          onClick={() => setExpanded({ ...asset, owner: images })}>{children}</button>;
      }
      return <a href={href || undefined} title={title} className="text-blue-600 hover:underline dark:text-blue-400"
        target={href?.startsWith('#') ? undefined : '_blank'} rel="noopener noreferrer">{children}</a>;
    },
  }), [images]);

  const visibleImage = expanded && images && expanded.owner === images ? expanded : null;
  return (
    <>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {content}
      </ReactMarkdown>
      {visibleImage && images && (
        <Dialog open onOpenChange={open => { if (!open) setExpanded(null); }}>
          <DialogContent aria-label={visibleImage.path.split('/').pop()}
            wrapperClassName="z-[10010]" className="flex w-fit max-w-[95vw] justify-center bg-background p-2">
            <MarkdownProjectImage path={visibleImage.path} fragment={visibleImage.fragment} load={images.load}
              placeholderUrl={images.cachedThumbnail(visibleImage.path)}
              className="max-h-[90vh] max-w-full object-contain" />
            <button type="button" aria-label={t('actions.close', 'Close')} onClick={() => setExpanded(null)}
              className="absolute right-2 top-2 rounded-full bg-background/90 p-2"><X className="h-4 w-4" /></button>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
