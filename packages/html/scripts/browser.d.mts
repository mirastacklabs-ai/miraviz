export declare const GENERATED_PATH: string;
export declare function assertInlineSafe(name: string, src: string): void;
export declare function buildBrowserScripts(): Promise<{ snapshot: string; live: string }>;
export declare function generatedSource(s: { snapshot: string; live: string }): string;
