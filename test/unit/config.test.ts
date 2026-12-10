import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../src/config.js";

const base = { IX_URL: "https://elo.example.test/ix-Archiv/rest/", IX_USER: "u", IX_PASSWORD: "p" };

function problems(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env);
  } catch (e) {
    if (e instanceof ConfigError) return e.problems;
    throw e;
  }
  return [];
}

describe("config", () => {
  it("applies defaults", () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({
      ixUrl: "https://elo.example.test/ix-Archiv/rest",
      ixLanguage: "de",
      ixCountry: "DE",
      ixTimeZone: "Europe/Berlin",
      linkTemplate: "elodms://{guid}",
      transport: "stdio",
      port: 8080,
      maxTextChars: 100000,
      accessTokens: [],
    });
    expect(c.projectField).toBeUndefined();
    expect(c.recordDir).toBeUndefined();
  });

  it("reads all variables", () => {
    const c = loadConfig({
      ...base,
      IX_LANGUAGE: "en",
      IX_COUNTRY: "US",
      IX_TIMEZONE: "UTC",
      LINK_TEMPLATE: "https://web/{id}",
      PROJECT_FIELD: "PROJNR",
      PROJECT_MASK: "Projekt",
      TRANSPORT: "HTTP",
      PORT: "9000",
      ACCESS_TOKENS: " a , b ,,",
      MAX_TEXT_CHARS: "5000",
      IX_RECORD_DIR: "/tmp/rec",
    });
    expect(c).toMatchObject({
      ixLanguage: "en",
      ixCountry: "US",
      ixTimeZone: "UTC",
      linkTemplate: "https://web/{id}",
      projectField: "PROJNR",
      projectMask: "Projekt",
      transport: "http",
      port: 9000,
      accessTokens: ["a", "b"],
      maxTextChars: 5000,
      recordDir: "/tmp/rec",
    });
  });

  it("reports all missing required variables at once", () => {
    expect(problems({})).toEqual([
      expect.stringContaining("IX_URL is required"),
      expect.stringContaining("IX_USER is required"),
      expect.stringContaining("IX_PASSWORD is required"),
    ]);
  });

  it("validates values", () => {
    expect(problems({ ...base, IX_URL: "not a url" })).toEqual([expect.stringContaining("IX_URL is not a valid URL")]);
    expect(problems({ ...base, IX_URL: "ftp://x" })).toEqual([expect.stringContaining("http or https")]);
    expect(problems({ ...base, TRANSPORT: "sse" })).toEqual([expect.stringContaining('TRANSPORT must be "stdio" or "http"')]);
    expect(problems({ ...base, PORT: "70000" })).toEqual([expect.stringContaining("PORT must be between")]);
    expect(problems({ ...base, PORT: "abc" })).toEqual([expect.stringContaining("PORT must be a positive integer")]);
    expect(problems({ ...base, MAX_TEXT_CHARS: "0" })).toEqual([expect.stringContaining("MAX_TEXT_CHARS")]);
    expect(problems({ ...base, LINK_TEMPLATE: "https://web/static" })).toEqual([expect.stringContaining("LINK_TEMPLATE must contain")]);
    expect(problems({ ...base, IX_CA_FILE: "/does/not/exist.pem" })).toEqual([expect.stringContaining("IX_CA_FILE does not exist")]);
  });

  it("requires ACCESS_TOKENS for http", () => {
    expect(problems({ ...base, TRANSPORT: "http" })).toEqual([expect.stringContaining("ACCESS_TOKENS is required")]);
    expect(problems({ ...base, TRANSPORT: "http", ACCESS_TOKENS: " , " })).toHaveLength(1);
  });

  it("loads an extra CA file", () => {
    const dir = mkdtempSync(join(tmpdir(), "elo-mcp-ca-"));
    const pem = join(dir, "ca.pem");
    writeFileSync(pem, "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n");
    expect(loadConfig({ ...base, IX_CA_FILE: pem }).ixCa).toContain("BEGIN CERTIFICATE");
    const bad = join(dir, "bad.pem");
    writeFileSync(bad, "nope");
    expect(problems({ ...base, IX_CA_FILE: bad })).toEqual([expect.stringContaining("does not contain a PEM certificate")]);
  });

  it("adds the system trust store from SSL_CERT_FILE or the default path", () => {
    const dir = mkdtempSync(join(tmpdir(), "elo-mcp-sysca-"));
    const pem = join(dir, "ca-certificates.crt");
    writeFileSync(pem, "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n");
    expect(loadConfig({ ...base, SSL_CERT_FILE: pem }).systemCaFile).toBe(pem);
    expect(loadConfig({ ...base, SSL_CERT_FILE: dir }).systemCa).toContain("BEGIN CERTIFICATE");
    expect(loadConfig({ ...base, SSL_CERT_FILE: pem, IX_SYSTEM_CA: "false" }).systemCa).toBeUndefined();
    expect(problems({ ...base, SSL_CERT_FILE: "/does/not/exist.crt" })).toEqual([expect.stringContaining("SSL_CERT_FILE does not exist")]);
    expect(problems({ ...base, IX_SYSTEM_CA: "maybe" })).toEqual([expect.stringContaining("IX_SYSTEM_CA must be")]);
    // Directory without ca-certificates.crt: readable *.pem files count, dangling symlinks are skipped.
    const certDir = mkdtempSync(join(tmpdir(), "elo-mcp-certdir-"));
    writeFileSync(join(certDir, "intern.pem"), "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n");
    symlinkSync("/does/not/exist.pem", join(certDir, "broken.pem"));
    expect(loadConfig({ ...base, SSL_CERT_FILE: certDir }).systemCa).toContain("BEGIN CERTIFICATE");
    const emptyDir = mkdtempSync(join(tmpdir(), "elo-mcp-empty-"));
    expect(problems({ ...base, SSL_CERT_FILE: emptyDir })).toEqual([expect.stringContaining("does not contain a readable PEM certificate")]);
  });

  it("resolves LINK_TEMPLATE presets and {ixBase} from IX_URL", () => {
    const tunnel = { ...base, IX_URL: "http://127.0.0.1:18080/ix-Archiv/rest/" };
    expect(loadConfig({ ...tunnel, LINK_TEMPLATE: "webclient" }).linkTemplate).toBe(
      "http://127.0.0.1:18080/ix-Archiv/plugin/de.elo.ix.plugin.proxy/web/#/archive/{guid}",
    );
    expect(loadConfig({ ...tunnel, LINK_TEMPLATE: "{ixBase}/plugin/de.elo.ix.plugin.proxy/web/#/archive/{id}" }).linkTemplate).toBe(
      "http://127.0.0.1:18080/ix-Archiv/plugin/de.elo.ix.plugin.proxy/web/#/archive/{id}",
    );
    expect(loadConfig({ ...tunnel, LINK_TEMPLATE: "ELODMS" }).linkTemplate).toBe("elodms://{guid}");
    expect(loadConfig(tunnel).linkTemplate).toBe("elodms://{guid}");
  });

  it("accepts URL-encoded placeholders and replaces the link host for tunnels and IP access", () => {
    const copied = "http://elo-server:9090/ix-Archiv/plugin/de.elo.ix.plugin.proxy/web/#/archive/%7Bguid%7D";
    const tunnel = { ...base, IX_URL: "http://127.0.0.1:18080/ix-Archiv/rest", LINK_TEMPLATE: copied };
    expect(loadConfig(tunnel).linkTemplate).toBe("http://elo-server:9090/ix-Archiv/plugin/de.elo.ix.plugin.proxy/web/#/archive/{guid}");
    expect(loadConfig({ ...tunnel, LINK_HOST: "ix" }).linkTemplate).toBe(
      "http://127.0.0.1:18080/ix-Archiv/plugin/de.elo.ix.plugin.proxy/web/#/archive/{guid}",
    );
    expect(loadConfig({ ...tunnel, LINK_HOST: "http://10.0.0.5:9090" }).linkTemplate).toBe(
      "http://10.0.0.5:9090/ix-Archiv/plugin/de.elo.ix.plugin.proxy/web/#/archive/{guid}",
    );
    expect(loadConfig({ ...tunnel, LINK_TEMPLATE: "elodms://%7Bguid%7D", LINK_HOST: "ix" }).linkTemplate).toBe("elodms://{guid}");
    expect(problems({ ...tunnel, LINK_HOST: "elo-server" })).toEqual([expect.stringContaining("LINK_HOST must be")]);
  });

  it("does not leak the password in messages", () => {
    const msg = problems({ ...base, IX_PASSWORD: "geheim", PORT: "x" }).join(" ");
    expect(msg).not.toContain("geheim");
  });
});
