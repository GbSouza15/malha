import { create } from "zustand";
import type { KeyCheckResult, PublicSettings, SettingsPatch, SonarCheckResult } from "../../../shared/api";
import { bridge } from "../lib/bridge";

interface SettingsState {
  settings: PublicSettings | null;
  load(): Promise<void>;
  update(patch: SettingsPatch): Promise<void>;
  setApiKey(key: string): Promise<void>;
  clearApiKey(): Promise<void>;
  test(candidate?: string): Promise<KeyCheckResult>;
  setSonarToken(token: string): Promise<void>;
  clearSonarToken(): Promise<void>;
  testSonar(candidate?: { url?: string; token?: string }): Promise<SonarCheckResult>;
}

export const useSettings = create<SettingsState>((set) => ({
  settings: null,
  async load() {
    set({ settings: await bridge.settings.get() });
  },
  async update(patch) {
    set({ settings: await bridge.settings.update(patch) });
  },
  async setApiKey(key) {
    set({ settings: await bridge.settings.setApiKey(key) });
  },
  async clearApiKey() {
    set({ settings: await bridge.settings.clearApiKey() });
  },
  test: (candidate) => bridge.settings.testApiKey(candidate),
  async setSonarToken(token) {
    set({ settings: await bridge.settings.setSonarToken(token) });
  },
  async clearSonarToken() {
    set({ settings: await bridge.settings.clearSonarToken() });
  },
  testSonar: (candidate) => bridge.settings.testSonar(candidate),
}));
