const extensionGlobal = globalThis as typeof globalThis & {
  browser?: typeof chrome;
  chrome?: typeof chrome;
};

export const api: typeof chrome = (extensionGlobal.browser ?? extensionGlobal.chrome)!;
