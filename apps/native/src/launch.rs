//! Explicit, offline preparation for the desktop trial. Only a private copy is upgraded.
use crate::{preferences::Preferences, profile};
use directories::BaseDirs;
use lexdistill_runtime::{OWNER, catalog, now};
use lexdistill_storage::{
    desktop::{cards, catalog::PrepareError},
    snapshot,
};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

const DB: &str = "lexdistill.db";
const OCCUPIED: &str =
    "试用目录已存在，未覆盖。请直接启动已有档案，或用 --data-dir 指定一个新目录。";
const UNSAFE: &str = "不能将原桌面档案作为试用目录。请先运行 --prepare-desktop。";
const IO: &str = "无法准备试用档案，请检查目录权限和可用空间。";
pub const HELP: &str = "LexDistill 原生预览
  lexdistill-native --version                                查看试用版本并退出
  lexdistill-native [--data-dir 试用目录]                    启动独立档案
  lexdistill-native --check-desktop                          用临时副本检查原桌面学习库
  lexdistill-native --prepare-desktop [--data-dir 新目录]    一次性创建试用副本并退出
默认目录为 com.lexdistill.native。试用进度不回写原客户端。长期对话、凭据和界面偏好保留在原客户端。";

pub fn directory() -> Result<Option<PathBuf>, String> {
    let base = BaseDirs::new().ok_or("无法确定系统数据目录。")?;
    let old = base.data_dir().join("com.lexdistill.desktop");
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if let [key] = args.as_slice()
        && key == "--check-desktop"
    {
        prepare(&old, None)?;
        return Ok(None);
    }
    let copying = args.first().is_some_and(|arg| arg == "--prepare-desktop");
    let dir = match &args[usize::from(copying)..] {
        [] => base.data_dir().join("com.lexdistill.native"),
        [key, value] if key == "--data-dir" && !value.is_empty() => {
            std::path::absolute(value).map_err(|_| IO)?
        }
        _ => return Err(HELP.into()),
    };
    if copying {
        prepare(&old, Some(&dir))?;
        return Ok(None);
    }
    verify_trial_path(&old, &dir)?;
    fs::create_dir_all(&dir).map_err(|_| IO)?;
    Ok(Some(dir))
}

fn verify_trial_path(old: &Path, dir: &Path) -> Result<(), &'static str> {
    if dir.starts_with(old)
        || dir
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return Err(UNSAFE);
    }
    if !old.try_exists().map_err(|_| IO)? {
        return Ok(());
    }
    // Check the nearest existing ancestor before creating anything. An alias
    // may point into the original profile even when the leaf is missing.
    let mut parent = dir;
    while !parent.try_exists().map_err(|_| IO)? {
        parent = parent.parent().ok_or(IO)?;
    }
    if parent
        .canonicalize()
        .map_err(|_| IO)?
        .starts_with(old.canonicalize().map_err(|_| IO)?)
    {
        return Err(UNSAFE);
    }
    let file = dir.join(DB);
    if file.try_exists().map_err(|_| IO)?
        && old.join(DB).try_exists().map_err(|_| IO)?
        && same_file::is_same_file(file, old.join(DB)).map_err(|_| IO)?
    {
        return Err(UNSAFE);
    }
    Ok(())
}

fn prepare(old: &Path, target: Option<&Path>) -> Result<(), String> {
    let source = old.join(DB);
    if !fs::symlink_metadata(&source).is_ok_and(|m| m.is_file()) {
        return Err("未找到可读取的原桌面学习库。请检查原客户端的学习目录。".into());
    }
    let parent = if let Some(dir) = target {
        match fs::symlink_metadata(dir) {
            Ok(_) => return Err(OCCUPIED.into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(_) => return Err(IO.into()),
        }
        verify_trial_path(old, dir)?;
        dir.parent().ok_or(IO)?.canonicalize().map_err(|_| IO)?
    } else {
        std::env::temp_dir().canonicalize().map_err(|_| IO)?
    };
    let stage = tempfile::Builder::new()
        .prefix(".lexdistill-trial-")
        .tempdir_in(parent)
        .map_err(|_| IO)?;
    let db = stage.path().join(DB);
    snapshot::restore_to_new(&source, &db).map_err(|e| match e {
        snapshot::Error::Busy => "原学习库忙或快照超时，请稍后重试。",
        _ => "无法创建学习库快照，请检查原库、目录权限和可用空间。",
    })?;
    let (from, to) = catalog()?
        .upgrade_snapshot(&db, OWNER, now()?)
        .map_err(|err| match err {
            PrepareError::Version => "原学习库版本或迁移记录不匹配，未创建试用档案。",
            _ => "无法升级或验证学习库副本，请检查原档案和磁盘空间。",
        })?;
    let lang = profile::load(&db, None)?.profile.goals.target_language;
    // Check the first page without the review command's automatic starter cards.
    cards::page(
        &db,
        OWNER,
        cards::PageRequest {
            language: lang,
            limit: 1,
            offset: 0,
            due_only: true,
        },
        now()?,
    )
    .map_err(|_| "无法读取副本中的复习卡。")?;
    if let Some(dir) = target {
        Preferences {
            lang,
            ..Default::default()
        }
        .save(stage.path())
        .map_err(|_| IO)?;
        publish(stage.path(), dir).map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                OCCUPIED
            } else {
                IO
            }
        })?;
        println!("试用档案已创建（学习库 {from} → {to}）。试用进度不会同步到原客户端。");
    } else {
        stage.close().map_err(|_| IO)?;
        println!("学习库副本检查通过（{from} → {to}），临时副本已清理。");
    }
    println!("长期对话、凭据和界面偏好保留在原客户端。");
    Ok(())
}

fn publish(stage: &Path, target: &Path) -> io::Result<()> {
    // Do not replace even an empty directory created by a simultaneous launch.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use rustix::fs::{CWD, RenameFlags, renameat_with};
        renameat_with(CWD, stage, CWD, target, RenameFlags::NOREPLACE)?;
        Ok(())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    fs::rename(stage, target)
}
