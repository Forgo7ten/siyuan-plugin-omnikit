import type { StoreCodec } from "../../../core/store/JsonStore.ts";
import {
  DEFAULT_MAX_TITLE_LENGTH,
  MAX_MAX_TITLE_LENGTH,
  MIN_MAX_TITLE_LENGTH,
  type TitledLinkConfig,
} from "./types.ts";

export function defaultTitledLinkConfig(): TitledLinkConfig {
  return {
    schemaVersion: 1,
    auto: { enabled: true },
    replaceTitle: false,
    fallbackToHostname: true,
    maxTitleLength: DEFAULT_MAX_TITLE_LENGTH,
  };
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name}: object required`);
  }
  return value as Record<string, unknown>;
}

function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${name}: boolean required`);
  return value;
}

function integerInRange(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name}: integer in range ${min}..${max} required`);
  }
  return value;
}

export function parseTitledLinkConfig(raw: unknown): TitledLinkConfig {
  const config = object(raw, "config");
  if (config.schemaVersion !== 1) {
    throw new Error("Only titled-link config schemaVersion 1 is supported");
  }
  const auto = object(config.auto, "auto");
  const maxTitleLength = config.maxTitleLength === undefined
    ? DEFAULT_MAX_TITLE_LENGTH
    : integerInRange(config.maxTitleLength, "maxTitleLength", MIN_MAX_TITLE_LENGTH, MAX_MAX_TITLE_LENGTH);

  return {
    schemaVersion: 1,
    auto: { enabled: boolean(auto.enabled, "auto.enabled") },
    replaceTitle: boolean(config.replaceTitle, "replaceTitle"),
    fallbackToHostname: boolean(config.fallbackToHostname, "fallbackToHostname"),
    maxTitleLength,
  };
}

export const titledLinkSettingsCodec: StoreCodec<TitledLinkConfig> = {
  defaults: defaultTitledLinkConfig,
  parse: parseTitledLinkConfig,
};

