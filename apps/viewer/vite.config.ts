import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig, type Plugin } from "vite";

import { fixedSandbox } from "./scripts/pdfjs-sandbox.ts";
import { formattedNumber } from "./src/form-numbers.ts";

// A porta é fixa (strictPort) porque o tauri.conf.json aponta para ela no devUrl.
const host = process.env.TAURI_DEV_HOST;

/// Os recursos que o pdf.js busca em runtime, por URL, e que o bundler não enxerga: os
/// CMaps das fontes CJK, as 14 fontes padrão, os decodificadores WebAssembly (JPEG 2000,
/// JBIG2, perfis de cor) e o interpretador dos cálculos de formulário, o perfil ICC e os ícones
/// das anotações sem aparência própria.
/// Copiados para `public/pdfjs/` a cada build — a pasta é derivada e ignorada pelo git —, saem
/// no `dist/` servidos pela própria origem do app, que é o que a CSP permite.
const PDFJS_ASSETS: Array<{ from: string; to: string; only?: RegExp }> = [
  ...["cmaps", "standard_fonts", "wasm", "iccs"].map((dir) => ({ from: dir, to: dir })),
  // O resto da pasta são os botões do visualizador do pdf.js, que o app não usa.
  { from: "web/images", to: "images", only: /^annotation-.*\.svg$/ },
];

function copyPdfjsAssets(): void {
  for (const { from, to, only } of PDFJS_ASSETS) {
    const source = fileURLToPath(new URL(`node_modules/pdfjs-dist/${from}`, import.meta.url));
    const target = fileURLToPath(new URL(`public/pdfjs/${to}`, import.meta.url));
    cpSync(source, target, {
      recursive: true,
      filter: (path) => path === source || !only || only.test(basename(path)),
    });
  }
}

interface Change {
  from: string;
  to: string;
}

/// Uma versão nova do pdf.js muda o texto: melhor parar aqui do que entregar sem a correção.
function changed(code: string, changes: Change[]): string {
  return changes.reduce((text, { from, to }) => {
    if (text.split(from).length !== 2) throw new Error(`pdf.js changed: ${from}`);
    return text.replace(from, () => to);
  }, code);
}

/// O pdf.js anota onde desenhou cada imagem, e a leitura noturna precisa disso para poupar as
/// fotografias. Dentro de um grupo de transparência, que ele desenha à parte e depois põe na
/// página, a anotação saía com o canto do grupo no lugar do canto da página. E os números de 16
/// bits em que ele a guarda erram por um pixel numa página ampliada.
const IMAGE_PLACE_FIX: Change[] = [
  // Os três rastreadores, um dentro do outro: só o de dentro sabe onde o grupo começa.
  ...[
    ["#clipBox", "Util.multiplyByDOMMatrix(this.#baseTransformStack.at(-1), ctx.getTransform())"],
    ["#bboxTracker.clipBox", "this.#bboxTracker.placeOf(ctx)"],
    ["#dependencyTracker.clipBox", "this.#dependencyTracker.placeOf(ctx)"],
  ].map(([box, place]) => {
    const getter = `  get clipBox() {\n    return this.${box};\n  }\n`;
    return { from: getter, to: `${getter}  placeOf(ctx) {\n    return ${place};\n  }\n` };
  }),
  {
    from: "this.imagesTracker?.record(ctx, width, height, this.dependencyTracker.clipBox);",
    to: "this.imagesTracker?.record(this.dependencyTracker.placeOf(ctx), width, height, this.dependencyTracker.clipBox);",
  },
  {
    from: "  record(ctx, width, height, clipBox) {",
    to: "  record(transform, width, height, clipBox) {",
  },
  {
    from: "    const transform = getCurrentTransform(ctx);\n    let coords;",
    to: "    let coords;",
  },
  { from: "FeatureTest.isFloat16ArraySupported ? Float16Array : Float32Array", to: "Float32Array" },
];

/// Os campos do formulário, na página: ao desenhá-la de novo, o pdf.js tomava por ausente o texto
/// vazio que o formato deu ao campo e mostrava o número cru, e procurava a opção escolhida como
/// um pedaço de texto, em que `10` cabe em `100`. E o botão de limpar deixava à vista a primeira
/// opção da lista que fica sem escolha.
const FIELD_SCREEN_FIX: Change[] = [
  {
    from: `      let fieldFormattedValues = storedData.formattedValue || this.data.textContent?.join("\\n") || null;
      if (fieldFormattedValues && this.data.comb) {
        fieldFormattedValues = fieldFormattedValues.replaceAll(/\\s+/g, "");
      }`,
    to: `      let fieldFormattedValues = storedData.formattedValue ?? null;
      if (fieldFormattedValues === null) {
        fieldFormattedValues = this.data.textContent?.join("\\n") ?? null;
        if (fieldFormattedValues && this.data.comb) {
          fieldFormattedValues = fieldFormattedValues.replaceAll(/\\s+/g, "");
        }
      }`,
  },
  {
    from: "if (storedData.value.includes(option.exportValue)) {",
    to: "if ([storedData.value].flat().includes(option.exportValue)) {",
  },
  {
    from: `      for (const option of selectElement.options) {
        option.selected = option.value === defaultValue;
      }`,
    to: "      selectElement.selectedIndex = Array.prototype.findIndex.call(selectElement.options, option => option.value === defaultValue);",
  },
];

/// A Apache-2.0 pede que o arquivo modificado diga que o foi. O `!` é o que faz o aviso ficar no
/// arquivo minificado.
const PAGE_NOTICE = `/*! pdf.js was modified by Violeta PDF: it also records where the images inside a transparency
 * group are, and with more precision; and a form field drawn again or reset shows what it holds.
 * The changes are in apps/viewer/vite.config.ts, at https://github.com/ArunaCoder/pdf-viewer. */
`;

function fixPdfjs(): Plugin {
  return {
    name: "pdfjs-fixes",
    enforce: "pre",
    transform: (code, id) =>
      /pdfjs-dist\/build\/pdf\.mjs$/.test(id)
        ? {
            code: PAGE_NOTICE + changed(code, [...IMAGE_PLACE_FIX, ...FIELD_SCREEN_FIX]),
            map: null,
          }
        : null,
  };
}

/// Ao contar as páginas de um arquivo danificado, o pdf.js para na primeira que não consegue
/// ler, e as seguintes somem do documento. Aqui a contagem segue adiante: a página ruim fica
/// com o erro dela, e as outras, no lugar certo. Um filho da árvore é visitado uma vez só, com
/// erro ou sem, e a contagem continua a acabar.
const COUNTING_FIX: Change[] = [
  { from: "const o=r[s];let l;", to: "const o=r[s];e.posInKids++;let l;" },
  {
    from: 'contains circular reference."));break}n.put(o);try{l=await i.fetchAsync(o)}catch(e){addPageError(e);break}}else l=o;',
    to: 'contains circular reference."));continue}n.put(o);try{l=await i.fetchAsync(o)}catch(e){addPageError(e);continue}}else l=o;',
  },
  {
    from: 'points to wrong type of object."));break}let f=l.getRaw("Type");if(f instanceof Ref)try{f=await i.fetchAsync(f)}catch(e){addPageError(e);break}',
    to: 'points to wrong type of object."));continue}let f=l.getRaw("Type");if(f instanceof Ref)try{f=await i.fetchAsync(f)}catch(e){addPageError(e);continue}',
  },
  { from: "posInKids:0});e.posInKids++}return r}", to: "posInKids:0})}return r}" },
];

/// Quando o PDF manda refazer o desenho dos campos, o pdf.js mostra e imprime o número cru
/// (`1234.56`) no campo que tem formato. Aqui ele sai como o formato manda.
const NUMBER_FIX: Change[] = [
  {
    from: '"string"!=typeof this.data.fieldValue&&(this.data.fieldValue="");',
    to: `"string"!=typeof this.data.fieldValue&&(this.data.fieldValue="");if(this._needAppearances){const text=(${formattedNumber.toString()})(this.data.fieldValue,this.data.actions?.get("Format"));if(text!==null){this._formattedValue=text;this.data.textContent=[text]}}`,
  },
  {
    from: "if(void 0===i){i=this.data.fieldValue;if(!i)return",
    to: "if(void 0===i){i=this._formattedValue??this.data.fieldValue;if(!i)return",
  },
];

/// O texto que o formato dá ao campo pode ser nenhum, como o do zero que não se mostra. O pdf.js o
/// tomava por ausente e desenhava o número cru, no arquivo e no papel; deixava como estava o
/// desenho do campo que voltou ao valor do arquivo; e, ao abrir, mostrava o valor que o desenho
/// não mostra. Este último só se segue no campo com formato próprio: as funções de formato do PDF
/// nunca escondem um valor, e o campo em branco é o que outro programa preencheu sem desenhar.
const BLANK_FORMAT_FIX: Change[] = [
  { from: "i=r.formattedValue||r.value;", to: "i=r.formattedValue??r.value;" },
  {
    from: "if(!this._hasValueFromXFA&&void 0===o&&void 0===r)return;i||=this.data.fieldValue",
    to: 'if(!this._hasValueFromXFA&&void 0===o&&void 0===r&&"string"!=typeof s?.formattedValue)return;i||=this.data.fieldValue',
  },
  {
    from: "const n=this.data.textContent;if(!n)return;",
    to: 'const n=this.data.textContent;if(!n){if(this.data.actions?.get("Format")?.some(e=>!/^\\s*AF\\w+\\([^()]*\\)\\s*(?:;\\s*)?$/.test(e)))this.data.textContent=[""];return}',
  },
];

/// Os cálculos precisam saber se a lista aceita o que se escreve nela, além das opções. E da que já
/// vem com várias escolhidas, o pdf.js só lhes entregava a primeira, e o total saía sem as outras.
const LIST_FIX: Change[] = [
  {
    from: "t=this.data.fieldValue.length>0?this.data.fieldValue[0]:null",
    to: "t=this.data.multiSelect&&this.data.fieldValue.length>1?this.data.fieldValue:this.data.fieldValue[0]??null",
  },
  {
    from: "items:this.data.options,",
    to: "items:this.data.options,acceptsText:this.data.combo&&this.hasFieldFlag(262144),",
  },
];

/// Ao fechar o documento que se lê por faixas, o pdf.js cala a falha das que ainda não vieram, e
/// quem precisava delas as pede de novo e espera para sempre: o worker ficaria vivo, com tudo o
/// que leu. Aqui a falha chega a quem as pediu, que para ali; se era a própria abertura, sem um
/// erro que ninguém trata.
const CLOSING_FIX: Change[] = [
  {
    from: "return n.promise.catch(e=>{if(!this.#D)throw e})}getStream()",
    to: "return n.promise}getStream()",
  },
  {
    from: "then(onSuccess,function(e){ensureNotTerminated();e instanceof XRefParseException",
    to: "then(onSuccess,function(e){e instanceof XRefParseException",
  },
];

/// A Apache-2.0 pede que o arquivo modificado diga que o foi.
const WORKER_NOTICE = `/* This file was modified by Violeta PDF: when counting the pages of a damaged document,
 * pdf.js goes on after a page it cannot read, instead of stopping there; a number is shown in the
 * format of its field when the file has no drawing of it, and nothing is shown when the format
 * gives no text; a list tells all that is chosen in it and whether it accepts other values; and a
 * document closed while it was being read no longer waits for what it had asked for. The changes
 * are in apps/viewer/vite.config.ts, at https://github.com/ArunaCoder/pdf-viewer. */
`;

function writePdfjsWorker(): void {
  const name = "pdf.worker.min.mjs";
  const source = new URL(`node_modules/pdfjs-dist/build/${name}`, import.meta.url);
  const changes = [
    ...COUNTING_FIX,
    ...NUMBER_FIX,
    ...BLANK_FORMAT_FIX,
    ...LIST_FIX,
    ...CLOSING_FIX,
  ];
  const code = changed(readFileSync(source, "utf8"), changes);
  writeFileSync(new URL(`public/pdfjs/${name}`, import.meta.url), WORKER_NOTICE + code);
}

const SANDBOX_NOTICE = `/* This file was modified by Violeta PDF: form calculations read, check and write numbers and
 * dates the Brazilian way, never return a total they could not compute, and leave the options of
 * a list as the file has them. The changes are in apps/viewer/scripts/pdfjs-sandbox.ts, at
 * https://github.com/ArunaCoder/pdf-viewer. */
`;

function writePdfjsSandbox(): void {
  const name = "pdf.sandbox.mjs";
  const source = new URL(`node_modules/pdfjs-dist/build/${name}`, import.meta.url);
  const code = fixedSandbox(readFileSync(source, "utf8"));
  writeFileSync(new URL(`public/pdfjs/${name}`, import.meta.url), SANDBOX_NOTICE + code);
}

// Do zero: o que uma versão anterior copiou e esta não copia não fica para trás.
rmSync(fileURLToPath(new URL("public/pdfjs", import.meta.url)), { recursive: true, force: true });
copyPdfjsAssets();
writePdfjsWorker();
writePdfjsSandbox();

/// A CSP de produção, lida de onde o Tauri a lê: o `vite preview`, que serve o build aos
/// testes de interface, roda sob a mesma régua do app instalado.
function productionCsp(): string {
  const path = fileURLToPath(new URL("src-tauri/tauri.conf.json", import.meta.url));
  const config = JSON.parse(readFileSync(path, "utf8")) as {
    app: { security: { csp: string } };
  };
  return config.app.security.csp;
}

export default defineConfig({
  // Tauri cuida do clear screen; preserva os logs do Rust no terminal.
  clearScreen: false,
  plugins: [fixPdfjs()],
  // Pré-empacotado para o `npm run app`, o pdf.js não passaria pelo plugin.
  optimizeDeps: { exclude: ["pdfjs-dist"] },
  server: {
    port: 1430,
    strictPort: true,
    host: host ?? false,
    ...(host ? { hmr: { protocol: "ws", host, port: 1431 } } : {}),
    // A recompilação de src-tauri é do Cargo.
    watch: { ignored: ["**/src-tauri/**"] },
  },
  preview: { headers: { "Content-Security-Policy": productionCsp() } },
  worker: { format: "es" },
  build: {
    // WebView2 é Chromium atual: o `await` de topo de módulo que carrega o pdf.js
    // (`src/pdfjs.ts`) não precisa de transpilação.
    target: "es2022",
    // O worker do pdf.js tem ~1,3 MB minificado, e o app o carrega do disco, não da rede:
    // o aviso de chunk grande do Vite é sobre tempo de download, que aqui não existe.
    chunkSizeWarningLimit: 1400,
    // Os avisos de licença, e o de que o pdf.js foi modificado, ficam no arquivo.
    rolldownOptions: { output: { comments: { legal: true } } },
  },
});
