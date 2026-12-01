import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---- Mocks ----

const mockOutputSuccess = vi.fn();
const mockOutputError = vi.fn();

vi.mock('../../src/lib/output.js', () => ({
  outputSuccess: (...args: any[]) => mockOutputSuccess(...args),
  outputError: (...args: any[]) => mockOutputError(...args),
}));

vi.mock('../../src/lib/with-auth.js', () => ({
  withAuth: async (_opts: any, fn: any) => fn(mockClient),
}));

vi.mock('../../src/lib/peer.js', () => ({
  resolveEntity: vi.fn(async () => ({ id: BigInt(1), className: 'User' })),
}));

vi.mock('../../src/lib/serialize.js', () => ({
  markedPeerId: vi.fn(() => '1'),
}));

// Hoisted telegram mock: records GetBotCallbackAnswer payloads.
const { mockInvoke, mockGetBotCallbackAnswer } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockGetBotCallbackAnswer: vi.fn().mockImplementation((args: any) => ({
    _type: 'GetBotCallbackAnswer',
    ...args,
  })),
}));

vi.mock('telegram', () => ({
  Api: {
    messages: {
      GetBotCallbackAnswer: mockGetBotCallbackAnswer,
    },
  },
}));

const mockClient: any = {
  getMessages: vi.fn(),
  invoke: mockInvoke,
};

// Import AFTER mocks are registered.
const { messageClickAction, extractButtons, serializeButtonList } = await import(
  '../../src/commands/message/click.js'
);

// ---- Helpers ----

function inlineMarkup(rows: any[]): any {
  return {
    className: 'ReplyInlineMarkup',
    rows: rows.map((buttons) => ({ className: 'KeyboardButtonRow', buttons })),
  };
}

function callbackButton(text: string, data: string): any {
  return { className: 'KeyboardButtonCallback', text, data: Buffer.from(data, 'utf8') };
}

function urlButton(text: string, url: string): any {
  return { className: 'KeyboardButtonUrl', text, url };
}

function fakeThis(opts: Record<string, unknown> = {}): any {
  return { optsWithGlobals: () => ({ ...opts }) };
}

function makeMessage(replyMarkup?: unknown): any {
  return { id: 42, className: 'Message', replyMarkup };
}

// ---- Tests ----

describe('extractButtons', () => {
  it('flattens rows row-major with 1-based indexes', () => {
    const buttons = extractButtons(
      inlineMarkup([
        [callbackButton('A', 'cb:a'), callbackButton('B', 'cb:b')],
        [callbackButton('C', 'cb:c')],
      ]),
    );
    expect(buttons.map((b) => [b.index, b.text, b.callbackData])).toEqual([
      [1, 'A', 'cb:a'],
      [2, 'B', 'cb:b'],
      [3, 'C', 'cb:c'],
    ]);
  });

  it('marks url buttons as link, not callback', () => {
    const [url, cb] = extractButtons(inlineMarkup([[urlButton('Site', 'https://x.test'), callbackButton('Ok', 'cb')]]));
    expect(url.kind).toBe('url');
    expect(url.url).toBe('https://x.test');
    expect(url.callbackData).toBeUndefined();
    expect(cb.kind).toBe('callback');
  });

  it('returns [] when there is no markup', () => {
    expect(extractButtons(undefined)).toEqual([]);
    expect(extractButtons({ className: 'ReplyKeyboardHide' })).toEqual([]);
  });
});

describe('serializeButtonList', () => {
  it('emits callback_data for callbacks and url for links', () => {
    const list = serializeButtonList(
      extractButtons(inlineMarkup([[callbackButton('📦 Каталог', 'cb:seller:menu'), urlButton('Сайт', 'https://x.test')]])),
    );
    expect(list).toEqual([
      { index: 1, text: '📦 Каталог', callback_data: 'cb:seller:menu' },
      { index: 2, text: 'Сайт', url: 'https://x.test' },
    ]);
  });
});

describe('message click', () => {
  const markup = () =>
    inlineMarkup([
      [callbackButton('📦 Каталог', 'cb:seller:menu')],
      [callbackButton('🧾 Заказы', 'cb:seller:orders'), urlButton('Сайт', 'https://x.test')],
    ]);

  beforeEach(() => {
    mockOutputSuccess.mockReset();
    mockOutputError.mockReset();
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue({ message: 'Готово' });
    mockGetBotCallbackAnswer.mockClear();
    mockClient.getMessages.mockReset();
    mockClient.getMessages.mockResolvedValue([makeMessage(markup())]);
  });

  it('lists buttons without pressing (--list)', async () => {
    await messageClickAction.call(fakeThis({ list: true }), 'bot', '42');

    expect(mockInvoke).not.toHaveBeenCalled();
    expect(mockOutputSuccess).toHaveBeenCalledWith({
      message_id: 42,
      buttons: [
        { index: 1, text: '📦 Каталог', callback_data: 'cb:seller:menu' },
        { index: 2, text: '🧾 Заказы', callback_data: 'cb:seller:orders' },
        { index: 3, text: 'Сайт', url: 'https://x.test' },
      ],
    });
  });

  it('presses a button by 1-based index and returns the bot answer', async () => {
    await messageClickAction.call(fakeThis(), 'bot', '42', '2');

    expect(mockGetBotCallbackAnswer).toHaveBeenCalledTimes(1);
    const payload = mockGetBotCallbackAnswer.mock.calls[0][0];
    expect(payload.msgId).toBe(42);
    expect(Buffer.isBuffer(payload.data)).toBe(true);
    expect(payload.data.toString('utf8')).toBe('cb:seller:orders');

    expect(mockOutputSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        clicked: true,
        index: 2,
        text: '🧾 Заказы',
        message_id: 42,
        answer: 'Готово',
      }),
    );
  });

  it('presses a button by callback_data', async () => {
    await messageClickAction.call(fakeThis({ data: 'cb:seller:menu' }), 'bot', '42');

    const payload = mockGetBotCallbackAnswer.mock.calls[0][0];
    expect(payload.data.toString('utf8')).toBe('cb:seller:menu');
    expect(mockOutputSuccess).toHaveBeenCalledWith(expect.objectContaining({ clicked: true, index: 1 }));
  });

  it('returns answer: null when the bot sends no toast', async () => {
    mockInvoke.mockResolvedValueOnce({});
    await messageClickAction.call(fakeThis(), 'bot', '42', '1');
    expect(mockOutputSuccess).toHaveBeenCalledWith(expect.objectContaining({ answer: null }));
  });

  it('errors when the message was not found', async () => {
    mockClient.getMessages.mockResolvedValueOnce([undefined]);
    await messageClickAction.call(fakeThis(), 'bot', '42', '1');

    expect(mockOutputError).toHaveBeenCalledWith('Message 42 not found', 'MESSAGE_NOT_FOUND');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('errors when the message has no reply markup', async () => {
    mockClient.getMessages.mockResolvedValueOnce([makeMessage(undefined)]);
    await messageClickAction.call(fakeThis(), 'bot', '42', '1');

    expect(mockOutputError).toHaveBeenCalledWith(expect.stringContaining('has no inline buttons'), 'NO_BUTTONS');
  });

  it('errors on out-of-range index and lists available buttons', async () => {
    await messageClickAction.call(fakeThis(), 'bot', '42', '9');

    const [message, code] = mockOutputError.mock.calls[0];
    expect(code).toBe('BUTTON_NOT_FOUND');
    expect(message).toContain('index 9');
    expect(message).toContain('1: 📦 Каталог');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('errors when no button carries the requested callback_data', async () => {
    await messageClickAction.call(fakeThis({ data: 'cb:nope' }), 'bot', '42');

    const [message, code] = mockOutputError.mock.calls[0];
    expect(code).toBe('BUTTON_NOT_FOUND');
    expect(message).toContain('cb:nope');
  });

  it('refuses to click url buttons', async () => {
    await messageClickAction.call(fakeThis(), 'bot', '42', '3');

    const [message, code] = mockOutputError.mock.calls[0];
    expect(code).toBe('NOT_CLICKABLE');
    expect(message).toContain('is a link');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('requires one selector', async () => {
    await messageClickAction.call(fakeThis(), 'bot', '42');
    expect(mockOutputError).toHaveBeenCalledWith(expect.stringContaining('Specify which button'), 'NO_BUTTON_SELECTOR');
  });

  it('rejects --list combined with --data', async () => {
    await messageClickAction.call(fakeThis({ list: true, data: 'cb:x' }), 'bot', '42');
    expect(mockOutputError).toHaveBeenCalledWith(expect.stringContaining('--list cannot be combined'), 'INVALID_OPTIONS');
  });

  it('propagates RPC errors with the Telegram code', async () => {
    mockInvoke.mockRejectedValueOnce(Object.assign(new Error('timeout'), { errorMessage: 'BOT_RESPONSE_TIMEOUT' }));
    await messageClickAction.call(fakeThis(), 'bot', '42', '1');

    expect(mockOutputError).toHaveBeenCalledWith('BOT_RESPONSE_TIMEOUT', 'BOT_RESPONSE_TIMEOUT');
    expect(mockOutputSuccess).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric button index', async () => {
    await messageClickAction.call(fakeThis(), 'bot', '42', 'abc');
    expect(mockOutputError).toHaveBeenCalledWith(expect.stringContaining('Button index'), 'INVALID_INPUT');
  });
});
