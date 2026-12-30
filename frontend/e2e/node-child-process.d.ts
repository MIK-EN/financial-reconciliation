// The project has no @types/node: only what the e2e setup calls is declared.
declare module "node:child_process" {
  export function execSync(
    command: string,
    options: { cwd: string; env: Record<string, string | undefined>; stdio: "pipe" },
  ): unknown;
}
