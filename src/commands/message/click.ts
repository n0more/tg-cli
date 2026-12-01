import type { Command } from 'commander';
import { Api } from 'telegram';
import { outputSuccess, outputError } from '../../lib/output.js';
import { resolveEntity } from '../../lib/peer.js';
import { markedPeerId } from '../../lib/serialize.js';
import { withAuth } from '../../lib/with-auth.js';
import { parseMessageId, parseIntegerOption } from '../../lib/validate.js';
import { formatError, translateTelegramError } from '../../lib/errors.js';
import { ErrorCode } from '../../lib/error-codes.js';
import type { GlobalOptions } from '../../lib/types.js';

/**
 * CLAWE-2494: `tg message click <chat> <msg-id> [index]`.
 *
 * Presses an inline keyboard button on a message. Telegram's Bot API cannot
 * emit `callback_query` itself, so a real MTProto client is the only way to
 * exercise inline UIs end-to-end (live smoke of the admin/seller bot).
 *
 * Buttons are addressed by:
 *   - 1-based index over `replyMarkup.rows[].buttons[]` in row-major order;
 *   - `--data <callback_data>` (exact match);
 *   - `--list` — print the flattened keyboard and do not click.
 *
 * Click goes through `Api.messages.GetBotCallbackAnswer`; the bot's toast/alert
 * text (if any) is returned as `answer`. URL/WebView buttons have nothing to
 * press server-side — they are reported as not clickable.
 */

export type ClickButtonKind = 'callback' | 'url' | 'webview' | 'switch_inline' | 'copy' | 'game' | 'other';

export interface ClickButton {
  /** 1-based, row-major over replyMarkup.rows[].buttons[]. */
  index: number;
  text: string;
  kind: ClickButtonKind;
  callbackData?: string;
  url?: string;
}

function buttonKind(button: Record<string, unknown>): ClickButtonKind {
  const className = String(button.className ?? button._type ?? '');
  if (className.includes('Callback') || button.data != null) return 'callback';
  if (className.includes('WebView')) return 'webview';
  if (className.includes('Url') || typeof button.url === 'string') return 'url';
  if (className.includes('SwitchInline')) return 'switch_inline';
  if (className.includes('Copy')) return 'copy';
  if (className.includes('Game')) return 'game';
  return 'other';
}

function decodeCallbackData(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
  return String(value);
}

/**
 * Flatten `replyMarkup.rows[].buttons[]` (row-major) into a 1-based list.
 *
 * Duck-typed on purpose: gramjs shapes vary between layers (callback/url/
 * webview/switch-inline/copy/game/plain reply-keyboard buttons), and tests
 * feed plain objects.
 */
export function extractButtons(replyMarkup: unknown): ClickButton[] {
  const rows = (replyMarkup as { rows?: unknown } | null | undefined)?.rows;
  if (!Array.isArray(rows)) return [];

  const buttons: ClickButton[] = [];
  for (const row of rows) {
    const cells = (row as { buttons?: unknown } | null | undefined)?.buttons;
    if (!Array.isArray(cells)) continue;
    for (const cell of cells) {
      const button = (cell ?? {}) as Record<string, unknown>;
      const kind = buttonKind(button);
      buttons.push({
        index: buttons.length + 1,
        text: typeof button.text === 'string' ? button.text : '',
        kind,
        ...(kind === 'callback' ? { callbackData: decodeCallbackData(button.data) } : {}),
        ...(typeof button.url === 'string' ? { url: button.url } : {}),
      });
    }
  }
  return buttons;
}

/** Wire shape for `--list` (contract: index/text + callback_data | url). */
export function serializeButtonList(buttons: ClickButton[]): Array<Record<string, unknown>> {
  return buttons.map((b) => {
    if (b.kind === 'callback') {
      return { index: b.index, text: b.text, callback_data: b.callbackData ?? '' };
    }
    if (b.kind === 'url' || b.kind === 'webview') {
      return { index: b.index, text: b.text, url: b.url ?? '' };
    }
    return { index: b.index, text: b.text, type: b.kind };
  });
}

function describeButtons(buttons: ClickButton[]): string {
  return buttons
    .map((b) => `${b.index}: ${b.text}${b.kind === 'callback' ? '' : ` [${b.kind}]`}`)
    .join(', ');
}

export async function messageClickAction(
  this: Command,
  chatInput: string,
  msgIdInput: string,
  indexInput?: string,
): Promise<void> {
  const opts = this.optsWithGlobals() as GlobalOptions & { data?: string; list?: boolean };

  const listOnly = opts.list === true;
  const hasData = typeof opts.data === 'string' && opts.data.length > 0;
  const hasIndex = indexInput !== undefined && indexInput !== '';

  if (listOnly && (hasData || hasIndex)) {
    outputError('--list cannot be combined with a button index or --data', ErrorCode.INVALID_OPTIONS);
    return;
  }
  if (!listOnly && hasData && hasIndex) {
    outputError('Choose one selector: <index> or --data <callback_data>', ErrorCode.INVALID_OPTIONS);
    return;
  }
  if (!listOnly && !hasData && !hasIndex) {
    outputError(
      'Specify which button to press: <index>, --data <callback_data>, or --list',
      ErrorCode.NO_BUTTON_SELECTOR,
    );
    return;
  }

  let messageId: number;
  try {
    messageId = parseMessageId(msgIdInput);
  } catch (err: unknown) {
    const { message, code } = formatError(err);
    outputError(message, code);
    return;
  }

  let buttonIndex: number | undefined;
  if (hasIndex) {
    try {
      buttonIndex = parseIntegerOption(indexInput!, 'Button index', {
        min: 1,
        code: ErrorCode.INVALID_INPUT,
      });
    } catch (err: unknown) {
      const { message, code } = formatError(err);
      outputError(message, code);
      return;
    }
  }

  await withAuth(opts, async (client) => {
    const entity = await resolveEntity(client, chatInput);

    const fetched = await client.getMessages(entity, { ids: [messageId] });
    const message = fetched[0];
    if (!message) {
      outputError(`Message ${messageId} not found`, ErrorCode.MESSAGE_NOT_FOUND);
      return;
    }

    const buttons = extractButtons((message as { replyMarkup?: unknown }).replyMarkup);
    if (buttons.length === 0) {
      outputError(
        `Message ${messageId} has no inline buttons (replyMarkup is empty)`,
        ErrorCode.NO_BUTTONS,
      );
      return;
    }

    if (listOnly) {
      outputSuccess({ message_id: messageId, buttons: serializeButtonList(buttons) });
      return;
    }

    let target: ClickButton | undefined;
    if (hasData) {
      target = buttons.find((b) => b.callbackData === opts.data);
    } else if (buttonIndex !== undefined) {
      target = buttons[buttonIndex - 1];
    }

    if (!target) {
      const wanted = hasData ? `callback_data "${opts.data}"` : `index ${buttonIndex}`;
      outputError(
        `No button with ${wanted}. Available (${buttons.length}): ${describeButtons(buttons)}`,
        ErrorCode.BUTTON_NOT_FOUND,
      );
      return;
    }

    if (target.kind !== 'callback' || target.callbackData === undefined) {
      const why =
        target.kind === 'url' || target.kind === 'webview'
          ? `button ${target.index} («${target.text}») is a link — open the URL, nothing is sent to the bot`
          : `button ${target.index} («${target.text}») is not a callback button (${target.kind}) — cannot be pressed`;
      outputError(why, ErrorCode.NOT_CLICKABLE);
      return;
    }

    let answer: string | null = null;
    try {
      const response = (await client.invoke(
        new Api.messages.GetBotCallbackAnswer({
          peer: entity,
          msgId: messageId,
          data: Buffer.from(target.callbackData, 'utf8'),
        }),
      )) as { message?: string } | undefined;
      answer = response?.message ?? null;
    } catch (err: unknown) {
      const { message, code } = translateTelegramError(err);
      outputError(message, code);
      return;
    }

    outputSuccess({
      clicked: true,
      index: target.index,
      text: target.text,
      message_id: messageId,
      chat_id: markedPeerId(entity),
      answer,
    });
  });
}
