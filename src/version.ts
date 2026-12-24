declare const __APP_VERSION__: string;
/** program version, from package.json at build time */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '1.3.28';
