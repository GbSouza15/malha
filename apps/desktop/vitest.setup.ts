// Os testes esperam a interface em português, qualquer que seja o idioma da máquina (o runner do GitHub é en-US):
// o i18n escolhe o idioma pelo navigator.language, que no Node vem do sistema.
const lang = process.env["MALHA_TEST_LANG"] ?? "pt-BR";
Object.defineProperty(globalThis, "navigator", { value: { ...globalThis.navigator, language: lang, languages: [lang] }, configurable: true });
