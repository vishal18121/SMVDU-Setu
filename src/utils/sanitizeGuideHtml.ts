import createDOMPurify from 'dompurify';

/**
 * Sanitizer for the HTML that Mammoth produces from the DOCX guides.
 * Run it on every Mammoth result immediately before it reaches dangerouslySetInnerHTML.
 *
 * Policy:
 * - DOMPurify HTML profile; script, event handlers and other active content are removed.
 * - Forbidden tags: style, form, input, button, iframe, object, embed, svg, math.
 * - Forbidden attributes: style, srcset. data-* attributes are not allowed.
 * - href: only http:, https:, mailto:, tel:, #fragments and relative URLs.
 * - img src: the same, plus data:image/(png|jpeg|gif|webp);base64,... only.
 *   data: is removed everywhere else, and data:image/svg+xml is always removed.
 * - Links with target="_blank" get rel="noopener noreferrer".
 *
 * No Trusted Types policy is created. The DOMPurify instance is created on first use,
 * so importing this module does not touch `window`.
 */

type Purifier = ReturnType<typeof createDOMPurify>;

const ALLOWED_URI_REGEXP = /^(?:(?:https?|mailto|tel):|[^a-z:]|[a-z0-9+.-]*(?:[/?#]|$))/i;
const SAFE_IMAGE_DATA_URI = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]*$/i;
const URL_ATTRIBUTES = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background']);

let purifier: Purifier | null = null;

function getPurifier(): Purifier {
  if (purifier) return purifier;
  const instance = createDOMPurify(window);

  instance.addHook('uponSanitizeAttribute', (node, data) => {
    if (!URL_ATTRIBUTES.has(data.attrName)) return;
    const value = data.attrValue.replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
    if (!/^data:/i.test(value)) return;
    const isImgSrc = node.nodeName.toLowerCase() === 'img' && data.attrName === 'src';
    if (!isImgSrc || !SAFE_IMAGE_DATA_URI.test(value)) {
      data.keepAttr = false;
    }
  });

  instance.addHook('afterSanitizeAttributes', node => {
    if (node.nodeName.toLowerCase() === 'a' && node.getAttribute('target') === '_blank') {
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });

  purifier = instance;
  return instance;
}

export function sanitizeGuideHtml(html: string): string {
  return getPurifier().sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object', 'embed', 'svg', 'math'],
    FORBID_ATTR: ['style', 'srcset'],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP,
    RETURN_TRUSTED_TYPE: false,
  }) as string;
}
