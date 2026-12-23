import * as vscode from 'vscode';
import type { RepoTracker, TrackedRepo } from './repoTracker';

/**
 * The repository of the file in the active editor. When the workspace has a
 * single tracked repository it is always the current one. Editors the Git
 * extension can't place (output, settings, untitled files) keep the previous
 * value, so focusing them doesn't clear the status bar.
 */
export class CurrentRepo implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<TrackedRepo | undefined>();
  readonly onDidChange = this.emitter.event;

  private currentRoot: string | undefined;
  private readonly disposables: vscode.Disposable[];

  constructor(
    private readonly tracker: RepoTracker,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.disposables = [
      vscode.window.onDidChangeActiveTextEditor((editor) => this.update(editor)),
      tracker.onDidChange(() => this.update(vscode.window.activeTextEditor)),
    ];
    this.update(vscode.window.activeTextEditor);
  }

  get value(): TrackedRepo | undefined {
    return this.currentRoot ? this.tracker.byRoot(this.currentRoot) : undefined;
  }

  /** Makes `repo` current until the active editor changes, e.g. after clicking its title bar icon. */
  set(repo: TrackedRepo): void {
    this.apply(repo.root, 'title bar icon clicked');
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.emitter.dispose();
  }

  private update(editor: vscode.TextEditor | undefined): void {
    const repos = this.tracker.repos;
    let next = this.currentRoot && this.tracker.byRoot(this.currentRoot) ? this.currentRoot : undefined;
    let reason = editor ? `editor ${editor.document.uri.toString()} is not in a git repository` : 'no active text editor';
    if (repos.length === 1) {
      next = repos[0].root;
      reason = 'only repository';
    } else if (editor) {
      const repo = this.tracker.forUri(editor.document.uri);
      if (repo !== undefined) {
        next = repo?.root;
        reason = repo
          ? `editor ${editor.document.uri.toString()}`
          : `editor ${editor.document.uri.toString()} is in no repository on a supported host`;
      }
    }
    this.apply(next, reason);
  }

  private apply(root: string | undefined, reason: string): void {
    if (root === this.currentRoot) {
      return;
    }
    this.currentRoot = root;
    this.log.info(`Current repository: ${root ?? 'none'} (${reason})`);
    this.emitter.fire(this.value);
  }
}
