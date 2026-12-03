import type { Page, TestType } from '@playwright/test';

import type { CoreEditor } from '@kerebron/editor';
import { Telemetry } from '@kerebron/editor/Telemetry';

declare module '@playwright/test' {
  interface Page {
    recordedEvents?: any[];
  }
}

export async function outputDebugState(
  page: Page,
  opts: { html?: boolean; title?: string } = {},
) {
  const [state, html] = await page.evaluate(() => {
    const editorElement = document.querySelector('.kb-component')!;
    const editor = (editorElement as any).editor as CoreEditor;

    function prettyHtml(element: Element, indent = 0): string {
      const pad = '  '.repeat(indent);
      const serializer = new XMLSerializer();

      const children = [...element.childNodes];

      if (!children.length) {
        return pad + serializer.serializeToString(element);
      }

      const lines = [
        pad + `<${element.tagName.toLowerCase()}${
          [...element.attributes]
            .map((attr) => ` ${attr.name}="${attr.value}"`)
            .join('')
        }>`,
      ];

      for (const child of children) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          lines.push(prettyHtml(child as Element, indent + 1));
        } else if (child.nodeType === Node.TEXT_NODE) {
          const text = child.textContent?.trim();
          if (text) {
            lines.push('  '.repeat(indent + 1) + text);
          }
        } else {
          lines.push(
            '  '.repeat(indent + 1) + serializer.serializeToString(child),
          );
        }
      }

      lines.push(`${pad}</${element.tagName.toLowerCase()}>`);

      return lines.join('\n');
    }

    const html = prettyHtml(editorElement);

    return [editor.state.toJSON(), html];
  });

  console.error(opts.title || 'TEST FAILURE DEBUG DATA');
  if (opts.html) {
    console.error(html);
  }
  console.error(JSON.stringify(state, null, 2));
  console.error(page.recordedEvents);
}

export function attachTestDebug(test: TestType<any, any>) {
  test.beforeEach(async ({ page }) => {
    page.recordedEvents = [];
    await page.exposeFunction('recordEvent', (event: any) => {
      page.recordedEvents?.push(event);
    });
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus) {
      await outputDebugState(page, { html: false });
    }
  });
}

export async function attachPlayWrightTelemetry(page: Page) {
  const keyboard = page.keyboard;

  for (const method of ['press', 'type', 'insertText', 'down', 'up'] as const) {
    const original = keyboard[method].bind(keyboard);

    (keyboard as any)[method] = (...args: any[]) => {
      page.recordedEvents?.push(`keyboard.${method}(${args.join(', ')})`);
      return original.apply(keyboard, args);
    };
  }

  await page.evaluate(() => {
    const editorElement = document.querySelector('.kb-component')!;
    const editor = (editorElement as any).editor as CoreEditor;

    const telemetry: Telemetry & { spans: Array<string> } = {
      enabled: true,
      spans: [],
      span: function <T>(name: string, fn: () => T): T {
        try {
          this.spans.push(name);
          const result = fn();

          if (result instanceof Promise) {
            return result
              .finally(() => {
                this.spans.pop();
              }) as T;
          }

          return result;
        } catch (e) {
          this.spans.pop();
          throw e;
        }
      },
      event: function (type: string, data: unknown): void {
        const spans: Array<string> = ([] as Array<string>).concat(
          this.spans,
        )
          .concat([type]);

        const span = spans.join('.');
        if (span.indexOf('pm2md') > -1) {
          return;
        }
        if (span.indexOf('md2pm') > -1) {
          return;
        }

        let safeData: unknown = data;
        try {
          structuredClone(safeData);
        } catch {
          safeData = undefined;
        }

        (window as any).recordEvent({
          spans,
          type,
          data: safeData,
        });
      },
      log: function (type: string, body: unknown): void {
      },
    };

    editor.di.register('telemetry', telemetry);
  });
}
