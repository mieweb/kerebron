// This class was copied from https://github.com/antonmedv/codejar/blob/3.7.0/linenumbers.ts
// and applied with further improvements and fixes

type Options = {
  class: string;
  wrapClass: string;
  width: string;
  color: string;
};

export const lineNumberOptions: Options = {
  class: 'codecrock-linenumbers',
  wrapClass: 'codecrock-wrap',
  color: '',
};

export function countLines(code: string): number {
  return code.split('\n').length;
}

export function withLineNumbers(
  highlight: (e: HTMLElement) => void,
  options: Partial<Options> = {},
) {
  let lineNumbers: HTMLElement;
  return function (editor: HTMLElement) {
    highlight(editor);

    if (!lineNumbers) {
      lineNumbers = initLineNumbers(editor, {
        ...lineNumberOptions,
        ...options,
      });
      editor.addEventListener(
        'scroll',
        () => lineNumbers.style.top = `-${editor.scrollTop}px`,
      );
    }

    const code = editor.textContent || '';
    const linesCount = countLines(code);

    let text = '';
    for (let i = 0; i < linesCount; i++) {
      text += `${i + 1}\n`;
    }

    lineNumbers.innerText = text;
  };
}

export function refreshNumbers(
  lineNumbers: HTMLElement,
  editor: HTMLElement,
) {
  const code = editor.textContent || '';
  const linesCount = countLines(code);

  let text = '';
  for (let i = 0; i < linesCount; i++) {
    text += `${i + 1}\n`;
  }
  lineNumbers.innerText = text;

  // Hack editor styles
  editor.style.marginLeft = `calc(40px + 5px)`;
}

export function initLineNumbers(
  dom: HTMLElement,
  editable: HTMLElement,
  opts: Options,
): HTMLElement {
  const css = getComputedStyle(editable);

  const wrap = document.createElement('div');
  wrap.className = opts.wrapClass;
  wrap.style.position = 'relative';

  const innerWrap = document.createElement('div');
  innerWrap.className = 'codecrock-linenumbers-inner-wrap';
  innerWrap.style.background = css.background;
  innerWrap.style.marginTop = css.borderTopWidth;
  innerWrap.style.marginBottom = css.borderBottomWidth;
  innerWrap.style.marginLeft = css.borderLeftWidth;
  innerWrap.style.borderTopLeftRadius = css.borderTopLeftRadius;
  innerWrap.style.borderBottomLeftRadius = css.borderBottomLeftRadius;

  const gutter = document.createElement('div');
  gutter.className = opts.class;
  innerWrap.appendChild(gutter);

  wrap.appendChild(innerWrap);

  // Add own styles
  gutter.style.width = opts.width;
  gutter.style.overflow = 'hidden';

  // Copy editor styles
  gutter.style.fontFamily = css.fontFamily;
  gutter.style.fontSize = css.fontSize;
  gutter.style.lineHeight = css.lineHeight;
  gutter.style.paddingTop = `calc(${css.paddingTop})`;
  gutter.style.paddingLeft = css.paddingLeft;
  gutter.style.borderTopLeftRadius = css.borderTopLeftRadius;
  gutter.style.borderBottomLeftRadius = css.borderBottomLeftRadius;

  // Add line numbers
  const lineNumbers = document.createElement('div');
  lineNumbers.setAttribute('class', 'codecrock-linenumber');
  lineNumbers.style.color = opts.color || css.color;
  lineNumbers.style.setProperty('mix-blend-mode', 'unset');
  gutter.appendChild(lineNumbers);

  // Tweak editor styles
  editable.style.paddingLeft =
    `calc(${opts.width} + ${gutter.style.paddingLeft} + 5px)`;
  editable.style.whiteSpace = 'pre';

  // Swap editor with a wrap
  dom.insertBefore(wrap, editable);
  wrap.appendChild(editable);

  editable.addEventListener(
    'scroll',
    () => lineNumbers.style.top = `-${editable.scrollTop}px`,
  );

  return lineNumbers;
}
