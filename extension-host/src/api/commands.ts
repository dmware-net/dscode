/**
 * VS Code Commands API
 *
 * Handles command registration and execution
 */

import { ExtensionHostBridge } from '../bridge';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TextEditor } from './textEditor';

type CommandHandler = (...args: any[]) => any;

export class CommandsAPI {
  private commands = new Map<string, { owner: string; handler: CommandHandler }>();
  private owner = new AsyncLocalStorage<string>();

  constructor(
    private bridge: ExtensionHostBridge,
    private activeEditor?: () => TextEditor | undefined,
    private activateCommand?: (id: string) => Promise<void>
  ) {
    // Listen for command execution requests from main app
    this.bridge.on('executeCommand', async (payload: any, respond: Function) => {
      const { command, args } = payload;
      if (!this.commands.has(command)) await this.activateCommand?.(command);

      const record = this.commands.get(command);
      if (record) {
        try {
          const result = await this.runWithExtension(record.owner, async () => record.handler(...(args || [])));
          respond({ success: true, result });
        } catch (error: any) {
          console.error(`[Commands] Error executing ${command}:`, error);
          respond({ success: false, error: error.message });
        }
      } else {
        console.warn(`[Commands] Command not found: ${command}`);
        respond({ success: false, error: `Command not found: ${command}` });
      }
    });
  }

  /**
   * Register a command handler
   */
  registerCommand(command: string, callback: CommandHandler): { dispose: () => void } {
    console.error(`[Commands] Registering: ${command}`);

    const owner = this.owner.getStore() ?? '__core__';

    if (this.commands.has(command)) {
      console.warn(`[Commands] Command already registered: ${command}`);
    }

    const record = { owner, handler: callback };
    this.commands.set(command, record);

    // Notify main app that command is available
    this.bridge.send('command-registered', { command, owner });

    return {
      dispose: () => {
        if (this.commands.get(command) === record && this.commands.delete(command)) {
          this.bridge.send('command-unregistered', { command, owner });
        }
      },
    };
  }

  /**
   * Register a text editor command
   */
  registerTextEditorCommand(
    command: string,
    callback: (textEditor: any, edit: any, ...args: any[]) => void
  ): { dispose: () => void } {
    return this.registerCommand(command, async (...args) => {
      const editor = this.activeEditor?.();
      if (!editor) throw new Error('No active text editor');
      const applied = await editor.edit(edit => callback(editor, edit, ...args));
      if (!applied) throw new Error('Editor changed before edits could be applied');
    });
  }

  /**
   * Execute a command
   */
  async executeCommand<T = any>(command: string, ...args: any[]): Promise<T> {
    console.error(`[Commands] Executing: ${command}`);
    if (!this.commands.has(command)) await this.activateCommand?.(command);

    // Check if it's a local command first
    const record = this.commands.get(command);
    if (record) {
      return this.runWithExtension(record.owner, async () => record.handler(...args));
    }

    // Otherwise, ask main app to execute it
    const result = await this.bridge.request('executeCommandRequest', {
      command,
      args,
    }) as { success: boolean; error?: string; result?: T };

    if (!result.success) {
      throw new Error(result.error || `Failed to execute command: ${command}`);
    }

    return result.result as T;
  }

  /**
   * Get all registered commands
   */
  getCommands(filterInternal?: boolean): Promise<string[]> {
    return Promise.resolve(Array.from(this.commands.keys()));
  }

  async runWithExtension<T>(extensionId: string, callback: () => T | Promise<T>): Promise<T> {
    return this.owner.run(extensionId, callback);
  }
}
