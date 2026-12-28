//! Status messages are one-way and best effort. Only static descriptions and
//! numeric counters cross this boundary. Never forward a device or builder log.
use crate::job::Event;
use std::{sync::mpsc::Sender, time::Instant};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Doing,
    Waiting,
    Retrying { deadline: Instant },
    Transfer { bytes: u64, total: u64 },
    Region { number: u64, total: u64 },
    Done,
}

#[derive(Clone, Copy, Debug)]
pub struct Update {
    pub label: &'static str,
    pub kind: Kind,
    pub at: Instant,
}

impl Update {
    pub fn detail(&self) -> String {
        match self.kind {
            Kind::Region { number, total } => format!("{} · {number} of {total}", self.label),
            _ => self.label.to_owned(),
        }
    }
}

#[derive(Clone, Default)]
pub struct Reporter(Option<Sender<Event>>);

impl Reporter {
    pub fn new(events: Sender<Event>) -> Self {
        Self(Some(events))
    }
    fn emit(&self, label: &'static str, kind: Kind) {
        if let Some(tx) = &self.0 {
            let _ = tx.send(Event::Detail(Update {
                label,
                kind,
                at: Instant::now(),
            }));
        }
    }
    pub fn doing(&self, label: &'static str) {
        self.emit(label, Kind::Doing);
    }
    pub fn waiting(&self, label: &'static str) {
        self.emit(label, Kind::Waiting);
    }
    pub fn retrying(&self, label: &'static str, deadline: Instant) {
        self.emit(label, Kind::Retrying { deadline });
    }
    pub fn done(&self, label: &'static str) {
        self.emit(label, Kind::Done);
    }
    pub fn transfer(&self, label: &'static str, bytes: u64, total: u64) {
        if total > 0 && bytes <= total {
            self.emit(label, Kind::Transfer { bytes, total });
        }
    }
    pub fn region(&self, label: &'static str, number: u64, total: u64) {
        if number > 0 && number <= total {
            self.emit(label, Kind::Region { number, total });
        }
    }
}

/// One in-memory record per run. Retries and progress ticks do not reset
/// the timer or turn into extra history rows.
pub struct Activity {
    pub start: Instant,
    pub current: Option<Update>,
    pub completed: Vec<Update>,
    pub end: Option<Instant>,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            start: Instant::now(),
            current: None,
            completed: Vec::new(),
            end: None,
        }
    }
}
impl Activity {
    pub fn record(&mut self, mut update: Update) {
        if update.kind == Kind::Done {
            self.current = None;
            if self
                .completed
                .last()
                .is_none_or(|last| last.label != update.label)
            {
                self.completed.push(update);
            }
            return;
        }
        if let Some(previous) = self.current {
            let same = previous.kind == update.kind
                || matches!((previous.kind,update.kind),
                    (Kind::Transfer{bytes:a,total:x},Kind::Transfer{bytes:b,total:y}) if a<=b && x==y);
            if previous.label == update.label && same {
                update.at = previous.at;
            }
        }
        self.current = Some(update);
    }
    pub fn time(&self) -> Instant {
        self.end.unwrap_or_else(Instant::now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn repeated_probes_and_transfer_ticks_keep_their_start_time() {
        let mut history = Activity::default();
        let start = history.start;
        for kind in [
            Kind::Waiting,
            Kind::Transfer {
                bytes: 30,
                total: 100,
            },
        ] {
            let label = "Test";
            history.record(Update {
                label,
                kind,
                at: start,
            });
            let tick = if kind == Kind::Waiting {
                kind
            } else {
                Kind::Transfer {
                    bytes: 80,
                    total: 100,
                }
            };
            history.record(Update {
                label,
                kind: tick,
                at: start + Duration::from_secs(8),
            });
            let active = history.current.unwrap();
            assert_eq!(active.kind, tick);
            assert_eq!(active.at, start);
        }
        assert!(history.completed.is_empty());
        history.record(Update {
            label: "Done",
            kind: Kind::Done,
            at: start + Duration::from_secs(10),
        });
        assert!(history.current.is_none());
        assert_eq!(history.completed.len(), 1);
    }
    #[test]
    fn status_is_optional_and_invalid_counters_are_not_displayed() {
        let (tx, rx) = mpsc::channel();
        let reporter = Reporter::new(tx);
        reporter.transfer("Data", 0, 0);
        reporter.region("Region", 7, 6);
        assert!(rx.try_recv().is_err());
        drop(rx);
        reporter.done("Readback complete");
        Reporter::default().waiting("No UI");
    }
}
