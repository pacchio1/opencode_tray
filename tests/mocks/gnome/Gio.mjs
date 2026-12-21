// Minimal Gio.File backed by the real filesystem, so the extension reads and
// writes real settings/state/cost files inside the test temp folder.
import fs from "node:fs";
import path from "node:path";

export const FileCreateFlags = { NONE: 0, REPLACE_DESTINATION: 1 };
export const FileQueryInfoFlags = { NONE: 0, NOFOLLOW_SYMLINKS: 1 };

function fileObject(p) {
  return {
    query_exists() {
      return fs.existsSync(p);
    },
    load_contents() {
      try {
        return [true, new Uint8Array(fs.readFileSync(p)), null];
      } catch {
        return [false, null, null];
      }
    },
    replace_contents(contents) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, Buffer.from(contents));
      return [true, null];
    },
    append_to() {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      return {
        write_all(contents) {
          fs.appendFileSync(p, Buffer.from(contents));
        },
        close() {},
      };
    },
    delete() {
      fs.unlinkSync(p);
    },
    query_info(attributes) {
      if (String(attributes || "").indexOf("symlink-target") !== -1) {
        let target = "";
        try {
          target = fs.readlinkSync(p);
        } catch {
          // not a symlink
        }
        return {
          get_symlink_target() {
            return target;
          },
        };
      }
      const stat = fs.statSync(p);
      return {
        get_attribute_uint64(name) {
          if (name === "time::modified") return Math.floor(stat.mtimeMs / 1000);
          if (name === "standard::size") return stat.size;
          return 0;
        },
        get_attribute_uint32(name) {
          if (name === "time::modified-usec") {
            return (Math.floor(stat.mtimeMs) % 1000) * 1000;
          }
          return 0;
        },
        get_symlink_target() {
          return "";
        },
      };
    },
    make_directory_with_parents() {
      fs.mkdirSync(p, { recursive: true });
    },
    get_uri() {
      return "file://" + p;
    },
  };
}

export const File = {
  new_for_path(p) {
    return fileObject(p);
  },
};

export const AppInfo = {
  opened: [],
  launch_default_for_uri(uri) {
    this.opened.push(uri);
  },
};

export function icon_new_for_string(s) {
  return { path: s, toString: () => s };
}

export default { File, AppInfo, FileCreateFlags, FileQueryInfoFlags, icon_new_for_string };
