// Entry ponto só pra testes manuais em browser real (não faz parte do
// build do plugin). Expõe FeatherTest.convertEpub no escopo global.
import { convertEpub } from "./convert";

(window as any).FeatherTest = { convertEpub };
