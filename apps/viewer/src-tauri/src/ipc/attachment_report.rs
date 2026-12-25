//! Os comandos da relação dos anexos (vide `crate::attachment_report`).

use std::ops::ControlFlow;
use std::slice;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter as _, Runtime};

use super::attachments::{choose, read_index};
use super::dto::{ReportProgress, SavedReport};
use super::{blocking, file_dialog, state_of};
use crate::assembly::write_from;
use crate::attachment_report::{build, suggested_name};
use crate::documents::{DocumentId, display_name};
use crate::error::IpcError;

/// O evento com quanto da relação já foi feito.
const PROGRESS_EVENT: &str = "attachment-report-progress";

/// De quanto em quanto tempo ele sai: a conta que muda mais depressa que isso não se lê, e o
/// leitor de tela diz cada uma.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(500);

/// Grava a relação dos anexos `attachment_ids` — todos, sem ela — onde a pessoa escolher.
/// `None` se ela desistir, no seletor ou com [`stop_attachment_report`].
#[tauri::command]
pub async fn save_attachment_report<R: Runtime>(
    document_id: DocumentId,
    attachment_ids: Option<Vec<u32>>,
    app: AppHandle<R>,
) -> Result<Option<SavedReport>, IpcError> {
    blocking(move || {
        let state = state_of(&app);
        let document = state.documents.get(document_id)?;
        let index = read_index(&document)?;
        let chosen = choose(&index, attachment_ids.as_deref())?;
        let picked = file_dialog(&app, "Salvar a relação dos anexos")
            .set_file_name(suggested_name(&document.name).as_str())
            .add_filter("Planilha CSV", &["csv"])
            .blocking_save_file();
        let Some(path) = picked.and_then(|path| path.into_path().ok()) else {
            return Ok(None);
        };
        let writing = state.closing.writing(display_name(&path));
        state.stopped_reports.begin(document_id);
        let mut told: Option<Instant> = None;
        let report = build(&document, &index, &chosen, attachment_ids.is_none(), |done| {
            if state.stopped_reports.is_stopped(document_id) {
                return ControlFlow::Break(());
            }
            if told.is_none_or(|at| at.elapsed() >= PROGRESS_INTERVAL) {
                told = Some(Instant::now());
                let progress = ReportProgress {
                    document_id,
                    done,
                    total: chosen.len(),
                };
                if let Err(error) = app.emit(PROGRESS_EVENT, progress) {
                    log::error!("could not notify the webview: {error}");
                }
            }
            ControlFlow::Continue(())
        });
        let Some(report) = report else {
            writing.done();
            return Ok(None);
        };
        write_from(
            slice::from_ref(&document.source),
            &state.documents,
            &path,
            &report.bytes,
        )?;
        writing.done();
        log::info!("wrote a report of {} attachments", report.listed);
        Ok(Some(SavedReport {
            place: state.saved_places.add(&path),
            path: path.display().to_string(),
            listed: report.listed,
            unread: report.unread,
            incomplete: report.is_incomplete,
        }))
    })
    .await
}

/// Para a relação em andamento do documento, sem gravar nada.
#[tauri::command]
pub async fn stop_attachment_report<R: Runtime>(document_id: DocumentId, app: AppHandle<R>) -> Result<(), IpcError> {
    blocking(move || {
        state_of(&app).stopped_reports.stop(document_id);
        Ok(())
    })
    .await
}
