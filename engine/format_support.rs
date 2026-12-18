use super::*;
use littlecore_littlefs_core::streaming::{
    format::{format, FormatDevice},
    migration::{copy_unlinked, CopyFrame, CopyWorkspace},
};

impl FormatDevice for &mut Image {
    fn capacity_bytes(&self) -> u64 {
        self.bytes.len() as u64
    }

    fn read_size(&self) -> u32 {
        1
    }

    fn program_size(&self) -> u32 {
        PAGE as u32
    }

    fn erase_block(&mut self, block: u32) -> Result<(), ()> {
        VirtualNor::erase(self, block)
    }

    fn program_page(&mut self, block: u32, page: &[u8; PAGE]) -> Result<(), ()> {
        VirtualNor::program(self, block, 0, page)
    }

    fn sync(&mut self) -> Result<(), ()> {
        VirtualNor::barrier(self)
    }
}

fn formatted(size: usize) -> Result<Image, String> {
    if !(2 * BLOCK..=MAX_BYTES).contains(&size) || size % BLOCK != 0 {
        return Err(String::from("InvalidGeometry"));
    }
    let mut image = Image::new(vec![255; size])?;
    let geometry = image.geometry();
    format(&mut &mut image, geometry, &mut [0; PAGE]).map_err(debug)?;
    Ok(image)
}

pub(super) fn format_image(input: &[u8]) -> Result<Image, String> {
    let size = u32::from_le_bytes(input.try_into().map_err(|_| "InvalidGeometry")?);
    let image = formatted(size as usize)?;
    image.verify()?;
    Ok(image)
}

pub(super) fn migrate_image(image: &Image) -> Result<Image, String> {
    let mut source = Image::mount(image)?;
    // Format an unpublished staging image. RC.2 checks source ownership
    // before modifying this destination during the copy.
    let mut candidate = formatted(image.bytes.len())?;
    mount_rw::<_, CACHE, _>(&mut candidate, &mut Workspace::new(), |mut destination| {
        copy_unlinked(
            &mut source,
            &mut destination,
            &mut CopyWorkspace::new(),
            &mut [CopyFrame::new(); 17],
            &mut [0; MAX_PATH],
            &mut [0; BLOCK],
        )
        .map_err(debug)?;
        destination.unmount().map_err(debug)
    })
    .map_err(debug)??;
    candidate.verify()?;
    compare_contents(image, &candidate)?;
    Ok(candidate)
}

fn compare_contents(source: &Image, candidate: &Image) -> Result<(), String> {
    let mut source = Image::mount(source)?;
    let mut candidate = Image::mount(candidate)?;
    let mut dirs = vec![b"/".to_vec()];
    let mut a_bytes = [0; BLOCK];
    let mut b_bytes = [0; BLOCK];
    while let Some(parent) = dirs.pop() {
        let mut a = read_entries(&mut source, &parent)?;
        let mut b = read_entries(&mut candidate, &parent)?;
        a.sort_unstable_by(|x, y| x.name.cmp(&y.name));
        b.sort_unstable_by(|x, y| x.name.cmp(&y.name));
        if a.len() != b.len() {
            return Err("MigrationMismatch".into());
        }
        for (a, b) in a.iter().zip(&b) {
            if a.name != b.name || a.size != b.size || a.directory != b.directory {
                return Err("MigrationMismatch".into());
            }
            let path = child_path(&parent, &a.name)?;
            if a.directory {
                dirs.push(path);
                continue;
            }
            let a = source
                .open_file(&path, &mut DirectoryState::new())
                .map_err(debug)?;
            let b = candidate
                .open_file(&path, &mut DirectoryState::new())
                .map_err(debug)?;
            loop {
                let a_count = source.read_file(a, &mut a_bytes).map_err(debug)?;
                let b_count = candidate.read_file(b, &mut b_bytes).map_err(debug)?;
                if a_count != b_count || a_bytes[..a_count] != b_bytes[..b_count] {
                    return Err("MigrationMismatch".into());
                }
                if a_count == 0 {
                    break;
                }
            }
            source.close_file(a).map_err(debug)?;
            candidate.close_file(b).map_err(debug)?;
        }
    }
    Ok(())
}
