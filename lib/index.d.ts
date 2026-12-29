type MaybePromise<T> = T | Promise<T>;
type Env = Record<string, string | undefined>;
type CommandName =
  | "up"
  | "rebuild"
  | "stop"
  | "restart"
  | "down"
  | "status"
  | "logs"
  | "reload"
  | "wp"
  | "wp-debug"
  | "shell"
  | "php"
  | "composer"
  | "dc";

export type Step = { compose: string[] } | { exec: string[] };
export interface Invocation {
  argv: string[];
  cwd: string;
  /** May contain credentials. Do not log this field. */
  env: Env;
  stdio: "inherit" | "ignore";
  /** When present, send UTF-8 stdout to this callback. Used by doctor. */
  onOutput?: (text: string) => void;
}
export function runProcess(call: Invocation): Promise<number>;
export type Runner = (
  call: Invocation,
  next: typeof runProcess,
) => MaybePromise<number>;

export interface CommandContext {
  settings: Settings;
  defaults: Record<CommandName, (args?: string[]) => Step[]>;
  compose(...args: string[]): Step;
  exec(program: string, ...args: string[]): Step;
}
export type Command = (
  context: CommandContext,
  args: string[],
) => MaybePromise<Step[]>;
export interface CommandEvent {
  settings: Settings;
  command: string;
  args: string[];
}

export interface Ports {
  http: number;
  database: number | false;
  mail: number;
  smtp: number;
  admin: number;
}
export interface Features {
  debug: boolean;
  mail: boolean;
  admin: boolean;
}

export interface LocalConfig {
  name?: string;
  /** WordPress directory relative to the project. */
  wordpress?: string;
  /** Relative to the WordPress directory. Use "." for a classic layout. */
  documentRoot?: string;
  /** Relative to documentRoot. */
  corePath?: string;
  multisite?: boolean;
  bind?: string;
  ports?: Partial<Ports>;
  features?: Partial<Features>;
  packages?: string | false;
  crosswind?: string | false;
  database?: { image?: string; directory?: string | false };
  phpVersion?: string;
  /** Container user for WP-CLI, shell, PHP CLI and Composer. */
  user?: string;
  compose?: {
    command?: string[];
    project?: string;
    /** Replaces the entire bundled stack, including platform overrides. */
    files?: string[];
    /** Append these files to the base definition in order. */
    overrides?: string[];
    profiles?: string[];
  };
  environment?: Record<string, string>;
  commands?: Record<string, Command>;
  hooks?: {
    before?: (event: CommandEvent) => MaybePromise<void>;
    after?: (event: CommandEvent) => MaybePromise<void>;
    error?: (event: CommandEvent & { error: unknown }) => MaybePromise<void>;
  };
  runner?: Runner;
}

export type ConfigFactory = (context: {
  root: string;
  env: Env;
  platform: string;
}) => MaybePromise<LocalConfig>;
export function defineConfig<T extends LocalConfig | ConfigFactory>(
  config: T,
): T;

export interface Settings {
  root: string;
  file?: string;
  name: string;
  project: string;
  wordpress: string;
  documentRoot: string;
  corePath: string;
  multisite: boolean;
  phpVersion: string;
  user?: string;
  bind: string;
  ports: Ports;
  features: Features;
  packages?: string;
  crosswind?: string;
  bundled: boolean;
  database: { directory?: string; image?: string };
  files: string[];
  profiles: string[];
}

export interface Check {
  name: string;
  status: "ok" | "warning" | "error";
  message?: string;
}
export interface Local {
  settings: Settings;
  commands: string[];
  plan(command: string, args?: string[]): Promise<Step[]>;
  run(command: string, args?: string[]): Promise<void>;
  doctor(): Promise<Check[]>;
}
export interface LocalOptions {
  root?: string;
  platform?: string;
  interactive?: boolean;
  /** Replaces the inherited process environment. */
  env?: Env;
  config?: string | LocalConfig | ConfigFactory;
  runner?: Runner;
}
export function createLocal(options?: LocalOptions): Promise<Local>;
export function createSite(
  root: string,
  options?: { port?: number; runner?: Runner },
): Promise<{ root: string; url: string }>;
