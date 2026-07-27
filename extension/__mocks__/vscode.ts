/** Minimal vscode mock so jest tests can import modules that import 'vscode' */
export const workspace = {
  getConfiguration: () => ({ get: (_: string, d: unknown) => d }),
  workspaceFolders: undefined,
};
export const window = {
  showInformationMessage: async () => undefined,
};
export const Uri = { file: (f: string) => ({ fsPath: f }) };
export const Range = class {};
export const Position = class {};
export const WorkspaceEdit = class {
  replace() {}
  insert() {}
  createFile() {}
};
export const ConfigurationTarget = { Global: 1 };
export enum ViewColumn { Beside = -2 }
export const commands = { registerCommand: () => ({ dispose: () => {} }) };
