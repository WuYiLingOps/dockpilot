use bollard::container::{ListContainersOptions, StatsOptions};
use bollard::query_parameters::DataUsageOptions;
use futures::future::join_all;
use futures::StreamExt;

use super::conn::{docker, CmdResult};
use super::dto::{
    BuildCacheDto, ContainerStatSampleDto, DockerInfoDto, HostStatsDto, NamedSizeDto, SystemDfDto,
};
use super::stats::{block_io, net_io};

fn docker_host() -> String {
    super::conn::active().profile.display_url()
}

#[tauri::command]
pub async fn docker_info() -> CmdResult<DockerInfoDto> {
    let d = docker().await?;
    let v = d
        .version()
        .await
        .map_err(|e| crate::i18n::tr("err.dockerVersionFailed", &[("err", &e.to_string())]))?;
    let info = d
        .info()
        .await
        .map_err(|e| crate::i18n::tr("err.dockerInfoFailed", &[("err", &e.to_string())]))?;

    Ok(DockerInfoDto {
        version: v.version.unwrap_or_default(),
        api_version: v.api_version.unwrap_or_default(),
        os: v.os.unwrap_or_default(),
        arch: v.arch.unwrap_or_default(),
        containers: info.containers.unwrap_or(0).max(0) as u64,
        running: info.containers_running.unwrap_or(0).max(0) as u64,
        paused: info.containers_paused.unwrap_or(0).max(0) as u64,
        stopped: info.containers_stopped.unwrap_or(0).max(0) as u64,
        images: info.images.unwrap_or(0).max(0) as u64,
        ncpu: info.ncpu.unwrap_or(0).max(0) as u64,
        mem_total: info.mem_total.unwrap_or(0).max(0) as u64,
        driver: info.driver.unwrap_or_default(),
        docker_root_dir: info.docker_root_dir.unwrap_or_default(),
        kernel_version: info.kernel_version.unwrap_or_default(),
        os_name: info.operating_system.unwrap_or_default(),
        os_type: info.os_type.unwrap_or_default(),
        logging_driver: info.logging_driver.unwrap_or_default(),
        plugins_volume: info
            .plugins
            .as_ref()
            .and_then(|p| p.volume.clone())
            .unwrap_or_default(),
        plugins_network: info
            .plugins
            .as_ref()
            .and_then(|p| p.network.clone())
            .unwrap_or_default(),
        host: docker_host(),
    })
}

/// 聚合所有运行中容器的 one-shot 资源采样；返回累计值，CPU% 与速率由前端差分计算
#[tauri::command]
pub async fn host_stats() -> CmdResult<HostStatsDto> {
    let d = docker().await?;
    let info = d
        .info()
        .await
        .map_err(|e| crate::i18n::tr("err.dockerInfoFailed", &[("err", &e.to_string())]))?;
    let list = d
        .list_containers(Some(ListContainersOptions::<String> {
            all: false,
            ..Default::default()
        }))
        .await
        .map_err(|e| crate::i18n::tr("err.runningContainersFailed", &[("err", &e.to_string())]))?;

    let samples = join_all(list.iter().map(|c| {
        let d = d.clone();
        let id = c.id.clone().unwrap_or_default();
        async move {
            let mut s = d.stats(
                &id,
                Some(StatsOptions {
                    stream: false,
                    one_shot: true,
                }),
            );
            s.next().await
        }
    }))
    .await;

    let mut out = HostStatsDto {
        online_cpus: info.ncpu.unwrap_or(0).max(1) as u64,
        ..Default::default()
    };
    for item in samples.into_iter().flatten() {
        let Ok(s) = item else { continue };
        if let Some(cpu) = &s.cpu_stats {
            out.cpu_total += cpu
                .cpu_usage
                .as_ref()
                .and_then(|u| u.total_usage)
                .unwrap_or(0);
            out.system_cpu += cpu.system_cpu_usage.unwrap_or(0);
        }
        out.mem_used += s.memory_stats.as_ref().and_then(|m| m.usage).unwrap_or(0);
        let (rx, tx) = net_io(&s);
        out.net_rx += rx;
        out.net_tx += tx;
        let (read, write) = block_io(&s);
        out.block_read += read;
        out.block_write += write;
    }
    out.containers_running = list.len() as u64;
    Ok(out)
}

/// 逐个采样全部运行中容器的 one-shot 资源统计；返回按容器拆分的累计计数器，
/// CPU% 与网络速率由前端相邻两次采样差分计算（同 host_stats 口径）。
/// 单容器采样失败静默跳过——统计是尽力而为的辅助信息，不因个别容器阻塞整页
#[tauri::command]
pub async fn containers_stats() -> CmdResult<Vec<ContainerStatSampleDto>> {
    let d = docker().await?;
    let list = d
        .list_containers(Some(ListContainersOptions::<String> {
            all: false,
            ..Default::default()
        }))
        .await
        .map_err(|e| crate::i18n::tr("err.runningContainersFailed", &[("err", &e.to_string())]))?;

    let samples = join_all(list.iter().map(|c| {
        let d = d.clone();
        let id = c.id.clone().unwrap_or_default();
        async move {
            let mut s = d.stats(
                &id,
                Some(StatsOptions {
                    stream: false,
                    one_shot: true,
                }),
            );
            let sample = s.next().await.map(|r| r.ok().map(|st| (id, st)));
            sample.flatten()
        }
    }))
    .await;

    let mut out = Vec::new();
    for item in samples.into_iter().flatten() {
        let (id, s) = item;
        let Some(cpu) = &s.cpu_stats else { continue };
        let mem_usage = s.memory_stats.as_ref().and_then(|m| m.usage).unwrap_or(0);
        let mem_limit = s.memory_stats.as_ref().and_then(|m| m.limit).unwrap_or(0);
        let (rx, tx) = net_io(&s);
        out.push(ContainerStatSampleDto {
            id,
            cpu_total: cpu
                .cpu_usage
                .as_ref()
                .and_then(|u| u.total_usage)
                .unwrap_or(0),
            system_cpu: cpu.system_cpu_usage.unwrap_or(0),
            online_cpus: u64::from(cpu.online_cpus.unwrap_or(1).max(1)),
            mem_usage,
            mem_limit,
            mem_percent: if mem_limit > 0 {
                (mem_usage as f64 / mem_limit as f64 * 100.0 * 100.0).round() / 100.0
            } else {
                0.0
            },
            net_rx: rx,
            net_tx: tx,
        });
    }
    Ok(out)
}

/// 一次 /system/df 同时取总量与树图明细；镜像/容器/卷的数量为条目数
#[tauri::command]
pub async fn system_df() -> CmdResult<SystemDfDto> {
    let d = docker().await?;
    let df = d
        .df(None::<DataUsageOptions>)
        .await
        .map_err(|e| crate::i18n::tr("err.disk_usage_generic", &[("err", &e.to_string())]))?;

    let mut out = SystemDfDto::default();

    for img in df.images.iter().flatten() {
        let size = img.size.max(0) as u64;
        out.images_size += size;
        out.images_count += 1;
        // 树图名称：首个 tag，无 tag 时用 12 位短 id
        let name = img
            .repo_tags
            .first()
            .cloned()
            .or_else(|| img.id.strip_prefix("sha256:").map(|s| s[..12].to_string()))
            .unwrap_or_else(|| "<none>".to_string());
        out.images.push(NamedSizeDto { name, size });
    }

    for c in df.containers.iter().flatten() {
        let rw = c.size_rw.unwrap_or(0).max(0) as u64;
        // 可写层为 0 时退回整个 rootfs 大小，避免树图全部缺席
        let size = if rw > 0 {
            rw
        } else {
            c.size_root_fs.unwrap_or(0).max(0) as u64
        };
        out.containers_size += rw;
        out.containers_count += 1;
        let name = c
            .names
            .as_ref()
            .and_then(|v| v.first())
            .map(|n| n.trim_start_matches('/').to_string())
            .or_else(|| c.id.as_ref().map(|id| id[..12].to_string()))
            .unwrap_or_else(|| "<unknown>".to_string());
        out.containers.push(NamedSizeDto { name, size });
    }

    for v in df.volumes.iter().flatten() {
        let size = v
            .usage_data
            .as_ref()
            .map(|u| u.size.max(0) as u64)
            .unwrap_or(0);
        out.volumes_size += size;
        out.volumes_count += 1;
        out.volumes.push(NamedSizeDto {
            name: v.name.clone(),
            size,
        });
    }

    for bc in df.build_cache.iter().flatten() {
        let size = bc.size.unwrap_or(0).max(0) as u64;
        out.build_cache_size += size;
        out.build_cache.push(BuildCacheDto {
            id: bc.id.clone().unwrap_or_default(),
            typ: bc.typ.as_ref().map(|t| t.to_string()).unwrap_or_default(),
            description: bc.description.clone().unwrap_or_default(),
            size,
            created_at: bc.created_at.clone(),
            in_use: bc.in_use.unwrap_or(false),
            shared: bc.shared.unwrap_or(false),
            usage_count: bc.usage_count.unwrap_or(0).max(0) as u64,
        });
    }

    Ok(out)
}

/// 原始 inspect JSON：kind ∈ container | image | network | volume，
/// 返回引擎原文（serde_json::Value），供前端通用 Inspect 查看器展示
/// 序列化引擎响应为 JSON（Value 转换失败时退回 Null）
fn to_json(v: impl serde::Serialize) -> serde_json::Value {
    serde_json::to_value(v).unwrap_or(serde_json::Value::Null)
}

#[tauri::command]
pub async fn inspect_docker(kind: String, id: String) -> CmdResult<serde_json::Value> {
    let d = docker().await?;
    let value = match kind.as_str() {
        "container" => d
            .inspect_container(&id, None::<bollard::container::InspectContainerOptions>)
            .await
            .map_err(|e| crate::i18n::tr("err.inspectContainerFailed", &[("err", &e.to_string())]))
            .map(to_json)?,
        "image" => d
            .inspect_image(&id)
            .await
            .map_err(|e| crate::i18n::tr("err.inspectImageFailed", &[("err", &e.to_string())]))
            .map(to_json)?,
        "network" => d
            .inspect_network(&id, None::<bollard::network::InspectNetworkOptions<String>>)
            .await
            .map_err(|e| crate::i18n::tr("err.inspectNetworkFailed", &[("err", &e.to_string())]))
            .map(to_json)?,
        "volume" => d
            .inspect_volume(&id)
            .await
            .map_err(|e| crate::i18n::tr("err.inspectVolumeFailed", &[("err", &e.to_string())]))
            .map(to_json)?,
        other => {
            return Err(crate::i18n::tr(
                "err.unknownInspectKind",
                &[("kind", other)],
            ))
        }
    };
    Ok(value)
}
