//! The app's song library: the same SQLite file and the same
//! `songs/<hash>.mid` store the app writes (see `src-tauri/src/songs.rs`).
//!
//! Held open read-only, so no tool can damage what is already there. The one
//! exception is creating a song (and the project it goes in), which opens a
//! second connection and only ever inserts — everything else an edit does
//! waits in `pending`.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use sha2::{Digest, Sha256};

pub struct Song {
    pub id: i64,
    pub title: String,
    pub file_name: String,
    pub hash: String,
    pub duration: f64,
    pub track_count: i64,
    pub favorite: bool,
    /// The project it belongs to, if any.
    pub project: Option<Project>,
}

/// A named set of songs that belong together (a game's soundtrack, a film's
/// cues). See `projects` in `src-tauri/src/songs.rs`.
#[derive(Clone, Debug, PartialEq)]
pub struct Project {
    pub id: i64,
    pub name: String,
}

pub struct Library {
    db: Connection,
    dir: PathBuf,
    root: PathBuf,
    /// Whether the app has given the library projects yet (it adds them the
    /// first time it opens an older library; this connection is read-only).
    has_projects: bool,
    /// Where `create` puts the songs it makes.
    new_songs_go_to: Option<i64>,
}

/// The columns of a `Song`, in order.
const SONG_COLUMNS: &str = "s.id, s.title, s.file_name, s.hash, s.duration, s.track_count, s.favorite, p.id, p.name";
/// The same when the library has no projects yet.
const SONG_COLUMNS_BEFORE_PROJECTS: &str =
    "s.id, s.title, s.file_name, s.hash, s.duration, s.track_count, s.favorite, NULL, NULL";

fn song(r: &rusqlite::Row<'_>) -> rusqlite::Result<Song> {
    let project = match (r.get::<_, Option<i64>>(7)?, r.get::<_, Option<String>>(8)?) {
        (Some(id), Some(name)) => Some(Project { id, name }),
        _ => None,
    };
    Ok(Song {
        id: r.get(0)?,
        title: r.get(1)?,
        file_name: r.get(2)?,
        hash: r.get(3)?,
        duration: r.get(4)?,
        track_count: r.get(5)?,
        favorite: r.get::<_, i64>(6)? != 0,
        project,
    })
}

/// Where the app keeps its data. `OTOMO_DATA_DIR` overrides it, which is what
/// the tests use and what a second install would set.
pub fn data_dir() -> Result<PathBuf, String> {
    if let Ok(dir) = std::env::var("OTOMO_DATA_DIR") {
        return Ok(PathBuf::from(dir));
    }
    let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    Ok(PathBuf::from(home).join("Library/Application Support/io.github.hibiki1213.otomo"))
}

impl Library {
    pub fn open(dir: &Path) -> Result<Self, String> {
        let path = dir.join("library.db");
        if !path.exists() {
            return Err(format!(
                "There is no library yet ({}). Open a MIDI file in Otomo once first.",
                path.display()
            ));
        }
        let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("Could not open the library: {e}"))?;
        let has_projects: bool = db
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projects')
                    AND EXISTS (SELECT 1 FROM pragma_table_info('songs') WHERE name = 'project_id')",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(Self { db, dir: dir.join("songs"), root: dir.to_path_buf(), has_projects, new_songs_go_to: None })
    }

    /// `SELECT … FROM songs s …` with the project joined when there are any.
    fn select_songs(&self) -> String {
        if self.has_projects {
            format!("SELECT {SONG_COLUMNS} FROM songs s LEFT JOIN projects p ON p.id = s.project_id")
        } else {
            format!("SELECT {SONG_COLUMNS_BEFORE_PROJECTS} FROM songs s")
        }
    }

    /// Most recently played first, favourites on top — the sidebar's order.
    /// With `project`, only the songs in it.
    pub fn list(&self, query: Option<&str>, project: Option<i64>, limit: i64) -> Result<Vec<Song>, String> {
        let like = format!("%{}%", query.unwrap_or_default().trim().to_lowercase());
        let in_project = match (project, self.has_projects) {
            (None, _) => "",
            (Some(_), true) => "AND s.project_id = ?3",
            (Some(_), false) => "AND ?3 IS NULL AND 0",
        };
        let mut stmt = self
            .db
            .prepare(&format!(
                "{}
                 WHERE (?1 = '%%' OR lower(s.title) LIKE ?1 OR lower(s.file_name) LIKE ?1) {in_project}
                 ORDER BY s.favorite DESC, coalesce(s.last_played, s.added_at) DESC
                 LIMIT ?2",
                self.select_songs()
            ))
            .map_err(|e| e.to_string())?;
        let rows = match project {
            Some(p) => stmt.query_map(params![like, limit, p], song),
            None => stmt.query_map(params![like, limit], song),
        }
        .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
    }

    pub fn get(&self, id: i64) -> Result<Song, String> {
        self.db
            .query_row(&format!("{} WHERE s.id = ?1", self.select_songs()), params![id], song)
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("song_id {id} is not in the library. Check with list_songs."))
    }

    /// Every project with how many songs it has, by name.
    pub fn projects(&self) -> Result<Vec<(Project, i64)>, String> {
        if !self.has_projects {
            return Ok(Vec::new());
        }
        let mut stmt = self
            .db
            .prepare(
                "SELECT p.id, p.name, (SELECT count(*) FROM songs s WHERE s.project_id = p.id)
                 FROM projects p ORDER BY p.name COLLATE NOCASE, p.id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((Project { id: r.get(0)?, name: r.get(1)? }, r.get(2)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
    }

    /// A project by its id or its name (case ignored).
    pub fn find_project(&self, id_or_name: &str) -> Result<Option<Project>, String> {
        if !self.has_projects {
            return Ok(None);
        }
        let wanted = id_or_name.trim();
        let id = wanted.parse::<i64>().ok();
        self.db
            .query_row(
                "SELECT id, name FROM projects WHERE id = ?1 OR name = ?2 COLLATE NOCASE
                 ORDER BY id = ?1 DESC LIMIT 1",
                params![id, wanted],
                |r| Ok(Project { id: r.get(0)?, name: r.get(1)? }),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    /// The project called `name`, started if there is none yet. Like
    /// `create`, this only ever adds.
    pub fn find_or_start_project(&self, name: &str) -> Result<Project, String> {
        if let Some(found) = self.find_project(name)? {
            return Ok(found);
        }
        let name = name.trim();
        if name.is_empty() {
            return Err("Give the project a name.".into());
        }
        if !self.has_projects {
            return Err("This library has no projects yet. Open Otomo once to update it, then try again.".into());
        }
        let db = self.writer()?;
        db.execute("INSERT INTO projects (name, created_at) VALUES (?1, ?2)", params![name, now()])
            .map_err(|e| format!("Could not write to the library: {e}"))?;
        Ok(Project { id: db.last_insert_rowid(), name: name.to_owned() })
    }

    /// Put the songs `create` makes from now on in this project.
    pub fn put_new_songs_in(&mut self, project: &Project) {
        self.new_songs_go_to = Some(project.id);
    }

    fn writer(&self) -> Result<Connection, String> {
        Connection::open(self.root.join("library.db")).map_err(|e| format!("Could not write to the library: {e}"))
    }

    pub fn bytes(&self, song: &Song) -> Result<Vec<u8>, String> {
        std::fs::read(self.dir.join(format!("{}.mid", song.hash)))
            .map_err(|e| format!("Could not read the file for \"{}\": {e}", song.title))
    }

    /// The song already stored with exactly these bytes, if any. The library
    /// keeps one song per file content, so a new song needs bytes of its own.
    pub fn with_same_file(&self, bytes: &[u8]) -> Result<Option<Song>, String> {
        let hash = format!("{:x}", Sha256::digest(bytes));
        let db = self.writer()?;
        let id: Option<i64> = db
            .query_row("SELECT id FROM songs WHERE hash = ?1", params![hash], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        drop(db);
        id.map(|id| self.get(id)).transpose()
    }

    /// Add a new song to the library. Purely additive: nothing existing is
    /// touched, which is why this is the only write the server makes. If a
    /// song with exactly these bytes is already there, that song is returned
    /// as it is (not renamed or moved); check `with_same_file` first when a
    /// distinct song is wanted.
    pub fn create(&self, title: &str, bytes: &[u8]) -> Result<Song, String> {
        let title = title.trim();
        if title.is_empty() {
            return Err("Give the song a title.".into());
        }
        let hash = format!("{:x}", Sha256::digest(bytes));
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let path = self.dir.join(format!("{hash}.mid"));
        let tmp = path.with_extension("part");
        std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;

        let db = self.writer()?;
        db.execute(
            "INSERT INTO songs (title, file_name, hash, bytes, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(hash) DO NOTHING",
            params![title, format!("{title}.mid"), hash, bytes.len() as i64, now()],
        )
        .map_err(|e| format!("Could not write to the library: {e}"))?;
        let added = db.changes() > 0;
        if let (true, Some(project)) = (added, self.new_songs_go_to) {
            db.execute("UPDATE songs SET project_id = ?2 WHERE hash = ?1", params![hash, project])
                .map_err(|e| format!("Could not write to the library: {e}"))?;
        }
        let id: i64 = db
            .query_row("SELECT id FROM songs WHERE hash = ?1", params![hash], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        self.get(id)
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// A library as the app leaves it, in a temp folder; `projects` false for
/// one the app made before projects existed and hasn't opened since.
#[cfg(test)]
pub(crate) fn test_library(name: &str, projects: bool) -> (PathBuf, Library) {
    let dir = std::env::temp_dir().join(format!("otomo-mcp-lib-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = Connection::open(dir.join("library.db")).unwrap();
    db.execute_batch(
        "CREATE TABLE songs (
            id INTEGER PRIMARY KEY, title TEXT NOT NULL, file_name TEXT NOT NULL,
            hash TEXT NOT NULL UNIQUE, bytes INTEGER NOT NULL, source_path TEXT,
            duration REAL NOT NULL DEFAULT 0, track_count INTEGER NOT NULL DEFAULT 0,
            added_at INTEGER NOT NULL, last_played INTEGER,
            play_count INTEGER NOT NULL DEFAULT 0, favorite INTEGER NOT NULL DEFAULT 0
         );",
    )
    .unwrap();
    if projects {
        db.execute_batch(
            "ALTER TABLE songs ADD COLUMN project_id INTEGER;
             CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                                    created_at INTEGER NOT NULL);",
        )
        .unwrap();
    }
    drop(db);
    let lib = Library::open(&dir).unwrap();
    (dir, lib)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library(name: &str, projects: bool) -> (PathBuf, Library) {
        test_library(name, projects)
    }

    #[test]
    fn a_library_from_before_projects_still_reads() {
        let (dir, lib) = library("old", false);
        let song = lib.create("Waltz", b"MThd-w").unwrap();
        assert_eq!(song.project, None);
        assert_eq!(lib.list(None, None, 10).unwrap().len(), 1);
        assert!(lib.list(None, Some(1), 10).unwrap().is_empty());
        assert!(lib.projects().unwrap().is_empty());
        assert_eq!(lib.find_project("Anything").unwrap(), None);
        assert!(lib.find_or_start_project("Film").is_err(), "nowhere to put it until the app updates the library");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn new_songs_land_in_a_project() {
        let (dir, mut lib) = library("new", true);
        let loose = lib.create("Loose", b"MThd-l").unwrap();
        assert_eq!(loose.project, None);

        let quest = lib.find_or_start_project("  Quest ").unwrap();
        assert_eq!(quest.name, "Quest");
        // Found again by name (any case) or id, not started twice.
        assert_eq!(lib.find_or_start_project("quest").unwrap(), quest);
        assert_eq!(lib.find_project(&quest.id.to_string()).unwrap(), Some(quest.clone()));
        assert!(lib.find_or_start_project("  ").is_err());

        lib.put_new_songs_in(&quest);
        let title = lib.create("Title", b"MThd-t").unwrap();
        let battle = lib.create("Battle", b"MThd-b").unwrap();
        assert_eq!(title.project.as_ref(), Some(&quest));
        assert_eq!(lib.get(battle.id).unwrap().project, Some(quest.clone()));

        let in_quest: Vec<_> = lib.list(None, Some(quest.id), 10).unwrap().into_iter().map(|s| s.title).collect();
        assert_eq!(in_quest.len(), 2);
        assert!(in_quest.contains(&"Title".to_string()) && in_quest.contains(&"Battle".to_string()));
        assert_eq!(lib.list(None, None, 10).unwrap().len(), 3);
        assert_eq!(lib.projects().unwrap(), vec![(quest, 2)]);
        assert_eq!(lib.get(loose.id).unwrap().project, None, "other songs stay where they were");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
