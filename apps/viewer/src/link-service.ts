// Os links de dentro do documento. Quem os cumpre é o pdf.js, que se cala quando não consegue:
// aqui o destino que não existe e a ação que o app não faz são ditos a quem clicou.

import { pointOf } from "./page-point";
import { type EventBus, type PDFDocumentProxy, type PDFLinkService, viewerLib } from "./pdfjs";
import { toast } from "./ui";

export interface LinkHost {
  print(): void;
  saveCopy(): void;
}

type DownloadManager = InstanceType<typeof viewerLib.DownloadManager>;
type Destination = Parameters<PDFLinkService["goToDestination"]>[0];

export const UNFOLLOWED =
  "Este link leva a outro arquivo ou pede uma ação que o visualizador não faz.";

/** O link para um arquivo anexado: quem abre e salva anexo é a gaveta, com as réguas dela. */
export function attachmentLinks(show: () => void): DownloadManager {
  class AttachmentLinks extends viewerLib.DownloadManager {
    override openOrDownloadData(): boolean {
      show();
      return false;
    }
  }
  return new AttachmentLinks();
}

export function linkService(eventBus: EventBus, host: LinkHost): PDFLinkService {
  class LinkService extends viewerLib.PDFLinkService {
    override async goToDestination(dest: Destination): Promise<void> {
      const pdf = this.pdfDocument as PDFDocumentProxy | null;
      if (!pdf) return;
      const point = await pointOf(pdf, dest).catch(() => null);
      // A aba pode ter fechado enquanto o destino era procurado.
      if (this.pdfDocument !== pdf) return;
      if (!point || point.page < 1 || point.page > pdf.numPages) {
        toast("info", "O lugar a que este link leva não existe no documento.");
        return;
      }
      await super.goToDestination(dest);
    }

    override executeNamedAction(action: string): void {
      switch (action) {
        case "FirstPage":
        case "LastPage":
          // Um salto como o de qualquer link: dá para voltar dele.
          this.pdfHistory?.pushCurrentPosition();
          super.executeNamedAction(action);
          break;
        case "NextPage":
        case "PrevPage":
        case "GoBack":
        case "GoForward":
          super.executeNamedAction(action);
          break;
        case "Print":
          host.print();
          break;
        case "SaveAs":
          host.saveCopy();
          break;
        default:
          toast("info", UNFOLLOWED);
      }
    }
  }
  return new LinkService({ eventBus, externalLinkTarget: viewerLib.LinkTarget.NONE });
}
