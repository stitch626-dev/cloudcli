import { useEffect, useRef, useState } from 'react';
import type { ImgHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';

type ProjectImageProps = Pick<ImgHTMLAttributes<HTMLImageElement>, 'alt' | 'title' | 'width' | 'height' | 'className'> & {
  path: string;
  fragment?: string;
  thumbnailWidth?: 256 | 960;
  placeholderUrl?: string;
  load: (path: string, width?: 256 | 960) => Promise<string>;
};

/** Used for inline Markdown thumbnails and the full-size image dialog in the code editor. */
export function MarkdownProjectImage({ path, fragment = '', thumbnailWidth, placeholderUrl, load, alt, ...attributes }: ProjectImageProps) {
  const { t } = useTranslation('codeEditor');
  const element = useRef<HTMLImageElement>(null);
  // Only a resolved URL for the current request can be displayed after scrolling or changing source.
  const [loaded, setLoaded] = useState<{ path: string; width?: number; url: string | null } | null>(null);
  useEffect(() => {
    let active = true;
    const request = () => {
      if (!active) return;
      void load(path, thumbnailWidth).then(url => { if (active) setLoaded({ path, width: thumbnailWidth, url }); }, () => {
        if (active) setLoaded({ path, width: thumbnailWidth, url: null });
      });
    };
    let observer: IntersectionObserver | undefined;
    if (thumbnailWidth && typeof IntersectionObserver === 'function' && element.current) {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer?.disconnect();
          request();
        }
      }, { rootMargin: '300px' });
      observer.observe(element.current);
    } else {
      request();
    }
    return () => { active = false; observer?.disconnect(); };
  }, [path, load, thumbnailWidth]);

  const current = loaded?.path === path && loaded.width === thumbnailWidth ? loaded : null;
  return <>
    <img ref={element} {...attributes} alt={alt ?? path.split('/').pop()}
      style={{ minHeight: '1em', minWidth: '1em' }} decoding="async"
      src={current?.url ? current.url + (thumbnailWidth ? '' : fragment) : placeholderUrl} />
    {!thumbnailWidth && !current?.url && (
      <span role="status" className="absolute bottom-2 rounded bg-background/90 px-2 py-1 text-xs">
        {current ? t('filePreview.error', 'Unable to display this file.') : t('filePreview.loading', 'Loading preview...')}
      </span>
    )}
  </>;
}
