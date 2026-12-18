/* Test-only host for unmodified upstream LittleFS v2.11.3. */
#include "lfs.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define BLOCK 4096
#define PAGE 256
#define MAX_IMAGE (16u * 1024 * 1024)

struct media {
    unsigned char *bytes;
    size_t length;
};

static unsigned char *address(const struct lfs_config *cfg, lfs_block_t block,
        lfs_off_t offset, lfs_size_t length) {
    struct media *media = cfg->context;
    if (block >= media->length / BLOCK || offset > BLOCK || length > BLOCK - offset) {
        return NULL;
    }
    return media->bytes + block * BLOCK + offset;
}

static int read_flash(const struct lfs_config *cfg, lfs_block_t block, lfs_off_t offset,
        void *buffer, lfs_size_t length) {
    const unsigned char *data = address(cfg, block, offset, length);
    if (!data) return LFS_ERR_IO;
    memcpy(buffer, data, length);
    return 0;
}

static int program(const struct lfs_config *cfg, lfs_block_t block, lfs_off_t offset,
        const void *buffer, lfs_size_t length) {
    unsigned char *data = address(cfg, block, offset, length);
    const unsigned char *input = buffer;
    if (!data || offset % PAGE || length % PAGE) return LFS_ERR_IO;
    for (lfs_size_t i = 0; i < length; i++) {
        if ((data[i] & input[i]) != input[i]) return LFS_ERR_CORRUPT;
    }
    memcpy(data, input, length);
    return 0;
}

static int erase(const struct lfs_config *cfg, lfs_block_t block) {
    unsigned char *data = address(cfg, block, 0, BLOCK);
    if (!data) return LFS_ERR_IO;
    memset(data, 255, BLOCK);
    return 0;
}

static int sync_flash(const struct lfs_config *cfg) {
    (void)cfg;
    return 0;
}

static void hex(const unsigned char *data, size_t length) {
    for (size_t i = 0; i < length; i++) printf("%02x", data[i]);
}

static int print_file(lfs_t *fs, const char *path) {
    int count;
    lfs_file_t file;
    unsigned char buffer[256];
    int rc = lfs_file_open(fs, &file, path, LFS_O_RDONLY);
    if (rc) return rc;
    while ((count = lfs_file_read(fs, &file, buffer, sizeof buffer)) > 0) {
        hex(buffer, (size_t)count);
    }
    rc = lfs_file_close(fs, &file);
    return count < 0 ? count : rc;
}

static int print_tree(lfs_t *fs, const char *parent, unsigned depth) {
    lfs_dir_t dir;
    struct lfs_info entry;
    if (depth > 16) return LFS_ERR_INVAL;
    int rc = lfs_dir_open(fs, &dir, parent);
    if (rc) return rc;
    while ((rc = lfs_dir_read(fs, &dir, &entry)) > 0) {
        if (!strcmp(entry.name, ".") || !strcmp(entry.name, "..")) continue;
        char path[1024];
        const char *prefix = strcmp(parent, "/") ? parent : "";
        int length = snprintf(path, sizeof path, "%s/%s", prefix, entry.name);
        if (length < 0 || length >= sizeof path) return LFS_ERR_INVAL;
        printf("%c ", entry.type == LFS_TYPE_DIR ? 'D' : 'F');
        hex((const unsigned char *)path, (size_t)length);
        if (entry.type == LFS_TYPE_REG) {
            putchar(' ');
            rc = print_file(fs, path);
            if (rc) return rc;
        }
        putchar('\n');
        if (entry.type == LFS_TYPE_DIR && (rc = print_tree(fs, path, depth + 1))) return rc;
    }
    int closed = lfs_dir_close(fs, &dir);
    return rc < 0 ? rc : closed;
}

static int put(lfs_t *fs, const char *path, const void *data, size_t length) {
    lfs_file_t file;
    int rc = lfs_file_open(fs, &file, path, LFS_O_CREAT | LFS_O_EXCL | LFS_O_WRONLY);
    if (rc) return rc;
    lfs_ssize_t count = lfs_file_write(fs, &file, data, (lfs_size_t)length);
    rc = lfs_file_close(fs, &file);
    return count == length ? rc : LFS_ERR_IO;
}

static int run(const char *mode, const char *filename, size_t size, int init) {
    struct media media = { NULL, size };
    FILE *file = NULL;
    int result = 1;
    if (!init) {
        file = fopen(filename, "rb");
        if (!file || fseek(file, 0, SEEK_END)) goto done;
        long length = ftell(file);
        if (length < 0 || fseek(file, 0, SEEK_SET)) goto done;
        media.length = (size_t)length;
    }
    if (media.length < 2 * BLOCK || media.length > MAX_IMAGE || media.length % BLOCK) goto done;
    media.bytes = malloc(media.length);
    if (!media.bytes) goto done;
    if (init) memset(media.bytes, 255, media.length);
    else if (fread(media.bytes, 1, media.length, file) != media.length) goto done;
    if (file) {
        fclose(file);
        file = NULL;
    }
    struct lfs_config cfg = {
        .context = &media, .read = read_flash, .prog = program, .erase = erase,
        .sync = sync_flash, .read_size = PAGE, .prog_size = PAGE, .block_size = BLOCK,
        .block_count = (lfs_size_t)(media.length / BLOCK), .block_cycles = 100,
        .cache_size = PAGE, .lookahead_size = 32,
    };
    lfs_t fs;
    if (init && lfs_format(&fs, &cfg)) goto done;
    if (lfs_mount(&fs, &cfg)) goto done;
    int rc;
    if (init) {
        unsigned char payload[8193];
        for (size_t i = 0; i < sizeof payload; ++i) payload[i] = (unsigned char)(i % 251);
        rc = lfs_mkdir(&fs, "/docs");
        if (!rc) rc = put(&fs, "/docs/original.bin", payload, sizeof payload);
        if (!rc) rc = put(&fs, "/empty", "", 0);
    } else if (!strcmp(mode, "attribute")) {
        rc = lfs_setattr(&fs, "/docs/readme.txt", 7, "test attribute", 14);
    } else if (!strcmp(mode, "edit")) {
        rc = put(&fs, "/from-c", "second pass", 11);
    } else {
        rc = print_tree(&fs, "/", 0);
    }
    int unmounted = lfs_unmount(&fs);
    if (rc || unmounted) goto done;
    if (init || !strcmp(mode, "edit") || !strcmp(mode, "attribute")) {
        file = fopen(filename, "wb");
        if (!file || fwrite(media.bytes, 1, media.length, file) != media.length || fflush(file)) goto done;
    }
    result = 0;
done:
    if (file) fclose(file);
    free(media.bytes);
    return result;
}

int main(int argc, char **argv) {
    if (argc == 4 && !strcmp(argv[1], "init")) {
        return run(argv[1], argv[2], strtoul(argv[3], NULL, 10), 1);
    }
    if (argc == 3 && (!strcmp(argv[1], "edit") || !strcmp(argv[1], "tree") || !strcmp(argv[1], "attribute"))) {
        return run(argv[1], argv[2], 0, 0);
    }
    return 2;
}
