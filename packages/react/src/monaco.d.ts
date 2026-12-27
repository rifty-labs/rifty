declare module '#monaco' {
  export const create: typeof import('monaco-editor/esm/vs/editor/editor.api.js').editor.create;
  export const styles: string;
}
