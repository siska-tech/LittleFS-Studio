use littlecore_littlefs_core::streaming::rw::{mount_rw, RwError, VirtualNor, Workspace};
use littlecore_littlefs_core::streaming::{
    DirectoryState, FileKindOrDirectory, Geometry, ReadDevice, StreamingFs,
};
use std::cell::RefCell;
use std::ops::Range;

mod format_support;

const BLOCK: usize = 4096;
const PAGE: usize = 256;
const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_PATH: usize = 1024;
const MAX_ENTRIES: usize = 8192;
const CACHE: usize = 256;

#[derive(Clone)]
struct Image {
    bytes: Vec<u8>,
    // Unknown history is treated as attempted. Only erase establishes known history.
    attempted: Vec<u16>,
}

impl Image {
    fn new(bytes: Vec<u8>) -> Result<Self, String> {
        if !(2 * BLOCK..=MAX_BYTES).contains(&bytes.len()) || bytes.len() % BLOCK != 0 {
            return Err("InvalidGeometry".into());
        }
        let attempted = vec![u16::MAX; bytes.len() / BLOCK];
        Ok(Self { bytes, attempted })
    }

    fn range(&self, block: u32, offset: u32, len: usize) -> Result<Range<usize>, ()> {
        let block = usize::try_from(block).map_err(|_| ())?;
        let offset = usize::try_from(offset).map_err(|_| ())?;
        if block >= self.attempted.len() || offset > BLOCK || len > BLOCK - offset {
            return Err(());
        }
        let start = block * BLOCK + offset;
        Ok(start..start + len)
    }

    fn verify(&self) -> Result<(), String> {
        let mut fs = Self::mount(self)?;
        let mut dirs = vec![b"/".to_vec()];
        let mut remaining = MAX_ENTRIES;
        let mut bytes_remaining = MAX_BYTES;
        let mut buffer = [0; BLOCK];
        while let Some(path) = dirs.pop() {
            for entry in read_entries(&mut fs, &path)? {
                remaining = remaining.checked_sub(1).ok_or("TraversalLimit")?;
                let child = child_path(&path, &entry.name)?;
                if entry.directory {
                    dirs.push(child);
                } else {
                    bytes_remaining = bytes_remaining
                        .checked_sub(entry.size as usize)
                        .ok_or("FileBytesLimit")?;
                    let token = fs
                        .open_file(&child, &mut DirectoryState::new())
                        .map_err(debug)?;
                    let mut count = 0;
                    loop {
                        let read = fs.read_file(token, &mut buffer).map_err(debug)?;
                        if read == 0 {
                            break;
                        }
                        count += read;
                        if count > entry.size as usize {
                            return Err("FileSizeMismatch".into());
                        }
                    }
                    fs.close_file(token).map_err(debug)?;
                    if count != entry.size as usize {
                        return Err("FileSizeMismatch".into());
                    }
                }
            }
        }
        Ok(())
    }

    fn mount(image: &Image) -> Result<StreamingFs<&Image, CACHE>, String> {
        StreamingFs::mount(image, image.geometry()).map_err(debug)
    }
}

impl ReadDevice for &Image {
    type Error = ();

    fn read(&mut self, block: u32, offset: u32, output: &mut [u8]) -> Result<(), ()> {
        output.copy_from_slice(&self.bytes[self.range(block, offset, output.len())?]);
        Ok(())
    }
}

impl ReadDevice for &mut Image {
    type Error = ();

    fn read(&mut self, block: u32, offset: u32, output: &mut [u8]) -> Result<(), ()> {
        (&**self).read(block, offset, output)
    }
}

impl VirtualNor for &mut Image {
    fn has_complete_c_v2_11_3_history(&self) -> bool {
        false
    }
    fn has_session_bounded_history(&self) -> bool {
        true
    }
    fn geometry(&self) -> Geometry {
        (**self).geometry()
    }
    fn program_size(&self) -> u32 {
        PAGE as u32
    }

    fn page_was_attempted(&mut self, block: u32, offset: u32) -> Result<bool, ()> {
        self.range(block, offset, PAGE)?;
        if offset as usize % PAGE != 0 {
            return Err(());
        }
        Ok(self.attempted[block as usize] & (1 << (offset as usize / PAGE)) != 0)
    }

    fn program(&mut self, block: u32, offset: u32, page: &[u8; PAGE]) -> Result<(), ()> {
        let range = self.range(block, offset, PAGE)?;
        if self.page_was_attempted(block, offset)? {
            return Err(());
        }
        self.attempted[block as usize] |= 1 << (offset as usize / PAGE);
        let target = &mut self.bytes[range];
        if target.iter().zip(page).any(|(old, new)| old & new != *new) {
            return Err(());
        }
        target.copy_from_slice(page);
        Ok(())
    }

    fn erase(&mut self, block: u32) -> Result<(), ()> {
        let range = self.range(block, 0, BLOCK)?;
        self.bytes[range].fill(0xff);
        self.attempted[block as usize] = 0;
        Ok(())
    }

    fn barrier(&mut self) -> Result<(), ()> {
        Ok(())
    }
}

impl Image {
    fn geometry(&self) -> Geometry {
        Geometry {
            block_size: BLOCK as u32,
            block_count: self.attempted.len() as u32,
        }
    }
}

fn debug(error: impl std::fmt::Debug) -> String {
    format!("{error:?}")
}

fn valid_path(path: &[u8]) -> Result<(), String> {
    if path.len() > MAX_PATH || path.first() != Some(&b'/') {
        return Err("InvalidPath".into());
    }
    if path != b"/" {
        for part in path[1..].split(|&byte| byte == b'/') {
            if part.is_empty()
                || part == b"."
                || part == b".."
                || part.len() > 255
                || part.contains(&0)
            {
                return Err("InvalidPath".into());
            }
        }
    }
    Ok(())
}

fn child_path(parent: &[u8], name: &[u8]) -> Result<Vec<u8>, String> {
    if name.contains(&b'/') || name.is_empty() {
        return Err("InvalidName".into());
    }
    let mut path = parent.to_vec();
    if path != b"/" {
        path.push(b'/');
    }
    path.extend(name);
    valid_path(&path)?;
    Ok(path)
}

struct Entry {
    directory: bool,
    size: u32,
    name: Vec<u8>,
}

fn read_entries(fs: &mut StreamingFs<&Image, CACHE>, path: &[u8]) -> Result<Vec<Entry>, String> {
    valid_path(path)?;
    let mut state = DirectoryState::new();
    let token = fs.open_dir(path, &mut state).map_err(debug)?;
    let mut name = [0; 255];
    let mut entries = Vec::new();
    while let Some(entry) = fs.read_dir(token, &mut state, &mut name).map_err(debug)? {
        if entries.len() >= MAX_ENTRIES {
            return Err("TraversalLimit".into());
        }
        entries.push(Entry {
            directory: entry.kind == FileKindOrDirectory::Directory,
            size: entry.size,
            name: name[..usize::from(entry.name_len)].to_vec(),
        });
    }
    fs.close_dir(token).map_err(debug)?;
    Ok(entries)
}

#[derive(Default)]
struct Session {
    input: Vec<u8>,
    output: Vec<u8>,
    image: Option<Image>,
    editable: bool,
}

impl Session {
    fn run(&mut self, op: u32) -> Result<Vec<u8>, String> {
        if op == 0 || op == 10 {
            let candidate = Image::new(std::mem::take(&mut self.input))?;
            candidate.verify()?;
            if op == 0 {
                self.image = Some(candidate);
                self.editable = false;
            }
            return Ok(Vec::new());
        }

        if matches!(op, 12 | 13) {
            let candidate = if op == 12 {
                format_support::format_image(&self.input)?
            } else {
                if !self.input.is_empty() {
                    return Err("InvalidMigrationRequest".into());
                }
                format_support::migrate_image(self.image.as_ref().ok_or("NoImage")?)?
            };
            self.image = Some(candidate);
            self.editable = true;
            return Ok(Vec::new());
        }

        let image = self.image.as_ref().ok_or("NoImage")?;
        match op {
            1 => {
                let mut bytes = Vec::new();
                for entry in read_entries(&mut Image::mount(image)?, &self.input)? {
                    bytes.push(u8::from(entry.directory));
                    bytes.extend(entry.size.to_le_bytes());
                    bytes.push(entry.name.len() as u8);
                    bytes.extend(entry.name);
                }
                Ok(bytes)
            }
            2 => {
                valid_path(&self.input)?;
                let mut fs = Image::mount(image)?;
                let mut dir = DirectoryState::new();
                let size = fs.stat(&self.input, &mut dir).map_err(debug)?.size as usize;
                if size > MAX_BYTES {
                    return Err("FileTooLarge".into());
                }
                let token = fs.open_file(&self.input, &mut dir).map_err(debug)?;
                let mut bytes = vec![0; size];
                let mut start = 0;
                while start < size {
                    let read = fs.read_file(token, &mut bytes[start..]).map_err(debug)?;
                    if read == 0 {
                        return Err("FileSizeMismatch".into());
                    }
                    start += read;
                }
                fs.close_file(token).map_err(debug)?;
                Ok(bytes)
            }
            3 | 14 => {
                let mut probe = image.clone();
                mount_rw::<_, CACHE, _>(&mut probe, &mut Workspace::new(), |_| ())
                    .map_err(debug)?;
                if op == 3 {
                    self.editable = true;
                }
                Ok(Vec::new())
            }
            4..=7 | 11 => {
                if !self.editable {
                    return Err("ReadOnly".into());
                }
                let mut candidate = image.clone();
                let mut args = self.input.splitn(2, |&byte| byte == 0);
                let first = args.next().ok_or("InvalidPath")?;
                valid_path(first)?;
                let second = args.next();
                if op == 6 {
                    valid_path(second.ok_or("InvalidPath")?)?;
                }
                mount_rw::<_, CACHE, _>(&mut candidate, &mut Workspace::new(), |mut fs| {
                    match op {
                        4 => fs.mkdir(first)?,
                        5 => fs.remove(first)?,
                        6 => {
                            let destination = second.ok_or(RwError::UnsupportedOperation)?;
                            // Check on the original read-only view to avoid implied replacement.
                            match Image::mount(image)
                                .map_err(|_| RwError::Indeterminate)?
                                .stat(destination, &mut DirectoryState::new())
                            {
                                Ok(_) => return Err(RwError::EntryExists),
                                Err(littlecore_littlefs_core::streaming::Error::NotFound) => (),
                                Err(error) => return Err(error.into()),
                            }
                            fs.rename(first, destination)?;
                        }
                        7 | 11 => {
                            if op == 11 {
                                let existing = Image::mount(image)
                                    .map_err(|_| RwError::Indeterminate)?
                                    .stat(first, &mut DirectoryState::new())?;
                                if existing.kind == FileKindOrDirectory::Directory {
                                    return Err(RwError::UnsupportedOperation);
                                }
                                fs.remove(first)?;
                            }
                            let token =
                                fs.create(first, second.ok_or(RwError::UnsupportedOperation)?)?;
                            fs.sync(token)?;
                            fs.close(token)?;
                        }
                        _ => return Err(RwError::UnsupportedOperation),
                    }
                    fs.unmount()?;
                    Ok::<(), RwError>(())
                })
                .map_err(debug)?
                .map_err(debug)?;
                candidate.verify()?;
                self.image = Some(candidate);
                Ok(Vec::new())
            }
            8 => {
                image.verify()?;
                Ok(image.bytes.clone())
            }
            9 => {
                image.verify()?;
                Ok(Vec::new())
            }
            _ => Err("UnknownOperation".into()),
        }
    }
}

thread_local! {
    static SESSION: RefCell<Session> = RefCell::new(Session::default());
}

#[no_mangle]
pub extern "C" fn reserve_input(len: u32) -> *mut u8 {
    if len as usize > MAX_BYTES + MAX_PATH + 1 {
        return std::ptr::null_mut();
    }
    SESSION.with_borrow_mut(|session| {
        session.input.resize(len as usize, 0);
        session.input.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn execute(op: u32) -> u32 {
    SESSION.with_borrow_mut(|session| {
        session.output = Vec::new();
        let result = session.run(op);
        session.input = Vec::new();
        match result {
            Ok(bytes) => {
                session.output = bytes;
                0
            }
            Err(error) => {
                session.output = error.into_bytes();
                1
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn output_pointer() -> *const u8 {
    SESSION.with_borrow(|session| session.output.as_ptr())
}

#[no_mangle]
pub extern "C" fn output_length() -> u32 {
    SESSION.with_borrow(|session| session.output.len() as u32)
}
