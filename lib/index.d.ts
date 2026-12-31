type MaybePromise<T> = T | Promise<T>;
type Env = Record<string, string | undefined>;
type CommandName =
  | "proxy"
  | "profile"
  | "probe"
  | "snapshot"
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

export type ProcessStep = { compose: string[] } | { exec: string[] };
export type Step =
  | ProcessStep
  | { image: string; pull?: false }
  | { proxy: "up" | "down" }
  | { profile: string[] }
  | { probe: string[] }
  | { snapshot: string[] };
export interface ProxyContext {
  settings: Settings;
  url: string;
  hostname: string;
  /** Loopback port for the upstream HTTP service. */
  port: number;
  execute(step: ProcessStep): Promise<void>;
}
export interface ProxyProvider {
  name: string;
  up(context: ProxyContext): MaybePromise<void>;
  down(context: ProxyContext): MaybePromise<void>;
  check?(context: ProxyContext): MaybePromise<string | void>;
}
export interface Snapshot {
  format: 1;
  name: string;
  created: string;
  project: string;
  database: string;
  tables: string[];
  bytes: number;
  sha256: string;
}
export type SnapshotResult =
  | Snapshot
  | Snapshot[]
  | { verified: true; name: string }
  | { restored: string; verified: true; backup?: string };
export interface Invocation {
  argv: string[];
  cwd: string;
  /** May contain credentials. Do not log this field. */
  env: Env;
  /** Snapshot streams use an open file descriptor for stdin or stdout. */
  stdio:
    | "inherit"
    | "ignore"
    | ["ignore" | number, "ignore" | number, "inherit" | "ignore"];
  /** When present, send UTF-8 stdout to this callback. Used by doctor and snapshots. */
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
  compose(...args: string[]): { compose: string[] };
  exec(program: string, ...args: string[]): { exec: string[] };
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
  /** auto, build, or a custom Docker image reference. */
  phpImage?: string;
  proxy?:
    | false
    | {
        hostname?: string;
        port?: number;
        trust?: boolean;
        provider?: ProxyProvider;
      };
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
  phpImage?: { mode: "build" } | { mode: "auto" | "custom"; reference: string };
  url: string;
  proxy:
    | false
    | { hostname: string; port: number; trust?: boolean; provider: string };
  stateDirectory: string;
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
export interface ProfileFunction {
  name: string;
  file: string;
  line?: number;
  calls: number;
  selfMs: number;
  includingChildrenMs: number;
  positiveSelfBytes: number;
}
export interface ProfileCall {
  caller: string;
  file: string;
  line: number;
  callee: string;
  calls: number;
  includingChildrenMs: number;
}
export interface DiagnosticHttp {
  status: number;
  bytes: number;
  totalMs: number;
}
export interface DiagnosticOptions {
  /** In-memory request credentials for an already validated local target. */
  headers?: Record<string, string>;
  validate?(
    response: DiagnosticHttp & { body: Uint8Array },
  ): MaybePromise<void>;
  signal?: AbortSignal;
}
export interface ProfileResult {
  schemaVersion: 1;
  kind: "profile";
  http: DiagnosticHttp;
  profileMs: number;
  peakUsedBytes: number;
  bytes: number;
  calls: number;
  functions: number;
  topSelf: ProfileFunction[];
  topMemory: ProfileFunction[];
  topCalls: ProfileCall[];
  localSelf: ProfileFunction[];
  localMemory: ProfileFunction[];
  localCalls: ProfileCall[];
  notes: string[];
  focus?: {
    matched: number;
    functions: ProfileFunction[];
    callers: ProfileCall[];
    callees: ProfileCall[];
  };
}
export type ProbeValue = string | number | boolean | null;
export interface ProbeResult {
  schemaVersion: 1;
  kind: "probe";
  http: DiagnosticHttp;
  hits: number;
  limitReached: boolean;
  stack: { file: string; line: number; name: string }[];
  values?: ProbeValue[];
  groups?: { value: ProbeValue; count: number }[];
}

export interface Local {
  settings: Settings;
  commands: string[];
  plan(command: string, args?: string[]): Promise<Step[]>;
  run(command: "snapshot", args: string[]): Promise<SnapshotResult | void>;
  run(command: "profile", args: string[]): Promise<ProfileResult | void>;
  run(command: "probe", args: string[]): Promise<ProbeResult | void>;
  run(
    command: string,
    args?: string[],
  ): Promise<void | SnapshotResult | ProfileResult | ProbeResult>;
  diagnose(
    kind: "profile",
    args: string[],
    options?: DiagnosticOptions,
  ): Promise<ProfileResult>;
  diagnose(
    kind: "probe",
    args: string[],
    options?: DiagnosticOptions,
  ): Promise<ProbeResult>;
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
  options?: {
    port?: number;
    runner?: Runner;
    proxy?: boolean;
    hostname?: string;
  },
): Promise<{ root: string; url: string }>;
