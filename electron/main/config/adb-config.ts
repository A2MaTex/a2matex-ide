import path from 'node:path';

import { RuntimeError } from '@application/runtime/runtime.error';
import { parseEnvFile } from '@electron/main/config/api-config';

interface AdbConfigInput {
  appPath: string;
  isPackaged: boolean;
  resolveRuntimeExecutable(): string;
  environment?: NodeJS.ProcessEnv;
}

export function loadAdbConfig(input: AdbConfigInput) {
  const environment = input.environment ?? process.env;
  const fileValues = input.isPackaged ? {} : parseEnvFile(path.join(input.appPath, '.env'));
  const environmentPath = environment.A2MATEX_ADB_PATH?.trim();
  const configured = environmentPath || fileValues.A2MATEX_ADB_PATH?.trim();
  if (configured) {
    if (
      !path.isAbsolute(configured) ||
      configured.includes('\0') ||
      (process.platform === 'win32' && path.extname(configured).toLowerCase() !== '.exe')
    ) {
      throw new RuntimeError(
        'RUNTIME_START_FAILED',
        'A2MATEX_ADB_PATH must be an absolute ADB executable path (.exe on Windows).',
        false,
      );
    }
    return {
      executable: configured,
      source: environmentPath ? 'environment' : 'development-file',
    };
  }

  return {
    executable: path.join(
      path.dirname(input.resolveRuntimeExecutable()),
      'platform-tools',
      process.platform === 'win32' ? 'adb.exe' : 'adb',
    ),
    source: 'bundled',
  };
}
