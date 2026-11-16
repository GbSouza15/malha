import { describe, expect, it } from "vitest";
import { appLabel, HELPER_SCRIPT, parseHelperLine } from "./notch-helper";

describe("ajudante do entalhe", () => {
  it("lê as linhas de música e de tela cheia; ignora o resto", () => {
    expect(parseHelperLine('{"fullscreen":true,"t":"fs"}')).toEqual({ t: "fs", fullscreen: true, top: false });
    expect(parseHelperLine('{"fullscreen":false,"top":true,"t":"fs"}')).toEqual({ t: "fs", fullscreen: false, top: true });
    expect(parseHelperLine('{"t":"media","none":true}')).toEqual({ t: "media", none: true });
    expect(parseHelperLine('{"t":"media","app":"Spotify.exe","title":"Música","artist":"Banda","status":"Playing","canPrev":true,"canNext":true}')).toEqual({
      t: "media",
      app: "Spotify.exe",
      title: "Música",
      artist: "Banda",
      status: "Playing",
      canPrev: true,
      canNext: true,
    });
    expect(parseHelperLine("AVISO: algo do PowerShell")).toBeNull();
    expect(parseHelperLine("{quebrado")).toBeNull();
  });

  it("a capa só entra como imagem embutida", () => {
    expect(parseHelperLine('{"t":"media","title":"x","cover":"data:image/jpeg;base64,AAAA"}')).toMatchObject({ cover: "data:image/jpeg;base64,AAAA" });
    expect(parseHelperLine('{"t":"media","title":"x","cover":"https://exemplo.com/capa.jpg"}')).toMatchObject({ cover: null });
    expect(parseHelperLine('{"t":"media","title":"x"}')).not.toHaveProperty("cover");
  });

  it("nome amigável do app que toca", () => {
    expect(appLabel("Spotify.exe")).toBe("Spotify");
    expect(appLabel("MSEdge")).toBe("Edge");
    expect(appLabel("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic")).toBe("Microsoft.ZuneMusic");
    expect(appLabel(undefined)).toBe("");
  });

  it("o script lê a mídia, controla e vigia a tela cheia; o backtick do tipo genérico do .NET sobrevive", () => {
    expect(HELPER_SCRIPT).toContain("GlobalSystemMediaTransportControlsSessionManager");
    expect(HELPER_SCRIPT).toContain("TryTogglePlayPauseAsync");
    expect(HELPER_SCRIPT).toContain("IAsyncOperation`1");
    expect(HELPER_SCRIPT).toContain("[MalhaWin]::State");
  });
});
