use super::{Repository, Target, digest, truncate};
use anyhow::{Context, Result, bail};
use curl::easy::{Easy, List};
use serde_json::{Value, json};
use std::time::Duration;

const API: &str = "https://api.github.com";
pub struct Client {
    token: String,
}

pub fn repository_name(input: &str) -> Result<String> {
    let name = input
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_end_matches('/')
        .trim_end_matches(".git");
    let parts: Vec<_> = name.split('/').collect();
    if parts.len() != 2
        || parts.iter().any(|part| {
            part.is_empty()
                || part.starts_with('.')
                || !part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
        })
    {
        bail!("仓库格式应为 owner/repo 或公开 GitHub 仓库地址");
    }
    Ok(name.into())
}
fn encode(input: &str) -> String {
    input
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}
fn sha(value: &Value) -> Result<String> {
    let sha = value["sha"].as_str().context("GitHub 未返回提交 SHA")?;
    if sha.len() != 40 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
        bail!("GitHub 提交 SHA 无效");
    }
    Ok(sha.into())
}

impl Client {
    pub fn new(token: &str) -> Self {
        Self {
            token: token.into(),
        }
    }
    fn get(&self, path: &str) -> Result<Value> {
        let mut address = format!("{API}{path}");
        for _ in 0..3 {
            let mut request = Easy::new();
            request.url(&address)?;
            request.timeout(Duration::from_secs(25))?;
            request.connect_timeout(Duration::from_secs(10))?;
            request.useragent("MUKE-GitHub-Watch/0.1")?;
            request.accept_encoding("")?;
            let mut headers = List::new();
            headers.append("Accept: application/vnd.github+json")?;
            headers.append("X-GitHub-Api-Version: 2022-11-28")?;
            if !self.token.is_empty() {
                headers.append(&format!("Authorization: Bearer {}", self.token))?;
            }
            request.http_headers(headers)?;
            let mut body = Vec::new();
            let mut location = None;
            {
                let mut transfer = request.transfer();
                transfer.write_function(|bytes| {
                    if body.len() + bytes.len() > 8 * 1024 * 1024 {
                        return Ok(0);
                    }
                    body.extend_from_slice(bytes);
                    Ok(bytes.len())
                })?;
                transfer.header_function(|line| {
                    if let Ok(line) = std::str::from_utf8(line)
                        && let Some((key, value)) = line.split_once(':')
                        && key.eq_ignore_ascii_case("location")
                    {
                        location = Some(value.trim().to_owned());
                    }
                    true
                })?;
                transfer.perform().context("GitHub 请求失败或超时")?;
            }
            let status = request.response_code()?;
            if matches!(status, 301 | 302 | 307 | 308)
                && let Some(next) = location
            {
                if !next.starts_with(&format!("{API}/")) {
                    bail!("GitHub 重定向离开 API 站点");
                }
                address = next;
                continue;
            }
            if status == 403 || status == 429 {
                bail!("GitHub 拒绝请求或触发限流，请检查 Token 和检查间隔");
            }
            if !(200..300).contains(&status) {
                bail!("GitHub 返回 HTTP {status}");
            }
            return serde_json::from_slice(&body).context("GitHub 返回内容无效");
        }
        bail!("GitHub 重定向次数过多")
    }
    pub fn target(&self, repo: &mut Repository) -> Result<Target> {
        let metadata = self.get(&format!("/repos/{}", repo.name))?;
        if metadata["private"] == true {
            bail!("当前插件仅公开展示公开仓库，请选择公开项目");
        }
        let id = metadata["id"].as_u64().context("GitHub 仓库标识缺失")?;
        if repo.github_id != 0 && repo.github_id != id {
            bail!("仓库身份发生变化，请删除后重新添加");
        }
        repo.github_id = id;
        repo.name = repository_name(metadata["full_name"].as_str().context("仓库名称缺失")?)?;
        match repo.mode.as_str() {
            "release" => {
                let values = self.get(&format!("/repos/{}/releases?per_page=100", repo.name))?;
                let release = values
                    .as_array()
                    .context("Release 列表无效")?
                    .iter()
                    .filter(|r| {
                        r["draft"] != true
                            && (repo.prereleases || r["prerelease"] != true)
                            && r["tag_name"]
                                .as_str()
                                .is_some_and(|name| name.contains(&repo.filter))
                    })
                    .max_by_key(|r| r["published_at"].as_str().unwrap_or(""))
                    .context("没有符合条件的 Release")?;
                let tag = release["tag_name"].as_str().context("Release 标签缺失")?;
                let commit = self.get(&format!("/repos/{}/commits/{}", repo.name, encode(tag)))?;
                let mut marker = format!("release:{}", release["id"]);
                if repo.watch_assets {
                    let mut assets=release["assets"].as_array().into_iter().flatten().map(|a|json!({"id":a["id"],"updated_at":a["updated_at"],"size":a["size"],"digest":a["digest"]})).collect::<Vec<_>>();
                    assets.sort_by_key(|a| a["id"].as_u64().unwrap_or(0));
                    marker.push_str(&digest(&serde_json::to_string(&assets)?));
                }
                Ok(Target {
                    sha: sha(&commit)?,
                    marker,
                    label: tag.into(),
                    notes: truncate(release["body"].as_str().unwrap_or(""), 10000),
                    url: format!(
                        "https://github.com/{}/releases/tag/{}",
                        repo.name,
                        encode(tag)
                    ),
                    observed_tags: Vec::new(),
                })
            }
            "tag" => {
                let values = self.get(&format!("/repos/{}/tags?per_page=100", repo.name))?;
                let tags = values
                    .as_array()
                    .context("标签列表无效")?
                    .iter()
                    .filter(|tag| {
                        tag["name"]
                            .as_str()
                            .is_some_and(|name| name.contains(&repo.filter))
                    })
                    .collect::<Vec<_>>();
                let chosen = tags
                    .iter()
                    .find(|tag| {
                        tag["name"]
                            .as_str()
                            .is_some_and(|name| !repo.seen.iter().any(|seen| seen == name))
                    })
                    .or_else(|| {
                        tags.iter().find(|tag| {
                            repo.baseline
                                .as_ref()
                                .is_some_and(|base| base.label == tag["name"])
                        })
                    })
                    .or_else(|| repo.baseline.is_none().then(|| tags.first()).flatten())
                    .context("未找到新标签或当前基线标签，请检查标签是否删除或超出扫描范围")?;
                let name = chosen["name"].as_str().context("标签名缺失")?;
                Ok(Target {
                    sha: sha(&chosen["commit"])?,
                    marker: format!("tag:{name}"),
                    label: name.into(),
                    notes: format!(
                        "发现标签 {name}。标签列表最多检查 100 个，发现时间不等于发布时间。"
                    ),
                    url: format!("https://github.com/{}/tree/{}", repo.name, encode(name)),
                    observed_tags: tags
                        .iter()
                        .filter_map(|tag| tag["name"].as_str().map(str::to_owned))
                        .collect(),
                })
            }
            "branch" => {
                let branch = if repo.branch.is_empty() {
                    metadata["default_branch"]
                        .as_str()
                        .context("默认分支缺失")?
                } else {
                    &repo.branch
                };
                let commit =
                    self.get(&format!("/repos/{}/commits/{}", repo.name, encode(branch)))?;
                Ok(Target {
                    sha: sha(&commit)?,
                    marker: format!("branch:{branch}"),
                    label: branch.into(),
                    notes: String::new(),
                    url: format!(
                        "https://github.com/{}/commits/{}",
                        repo.name,
                        encode(branch)
                    ),
                    observed_tags: Vec::new(),
                })
            }
            _ => bail!("跟踪方式无效"),
        }
    }
    pub fn compare(
        &self,
        repo: &Repository,
        base: &Target,
        target: &Target,
    ) -> Result<(String, String)> {
        let mut commits = Vec::new();
        let mut files = Vec::new();
        let mut status = String::new();
        let mut total = 0;
        if base.sha != target.sha {
            for page in 1..=3 {
                let comparison = self.get(&format!(
                    "/repos/{}/compare/{}...{}?per_page=100&page={page}",
                    repo.name, base.sha, target.sha
                ))?;
                if page == 1 {
                    status = comparison["status"]
                        .as_str()
                        .context("比较状态缺失")?
                        .into();
                    total = comparison["total_commits"].as_u64().unwrap_or(0);
                    files = comparison["files"].as_array().cloned().unwrap_or_default();
                }
                let page_commits = comparison["commits"].as_array().context("提交列表无效")?;
                commits.extend(page_commits.iter().map(|c|json!({"sha":c["sha"],"message":truncate(c["commit"]["message"].as_str().unwrap_or(""),2000)})));
                if page_commits.len() < 100 || commits.len() as u64 >= total {
                    break;
                }
            }
        }
        let mut input = format!(
            "仓库：{}\n比较：{}...{}\n分支关系：{}\n发布说明：{}\n提交列表：{}\n文件变化：\n",
            repo.name,
            base.sha,
            target.sha,
            status,
            target.notes,
            serde_json::to_string(&commits)?
        );
        let mut included = 0;
        let mut missing_patch = 0;
        for file in &files {
            let name = file["filename"].as_str().unwrap_or("");
            let patch = file["patch"].as_str();
            if patch.is_none() {
                missing_patch += 1;
            }
            let piece = format!(
                "\n{} ({}) +{} -{}\n{}\n",
                name,
                file["status"],
                file["additions"],
                file["deletions"],
                truncate(
                    patch.unwrap_or("[GitHub 未提供 diff，可能是二进制或过大文件]"),
                    8000
                )
            );
            if input.len() + piece.len() > 60000 {
                break;
            }
            input.push_str(&piece);
            included += 1;
        }
        let coverage = format!(
            "提交 {}/{}；文件 {}/{}（GitHub 比较接口最多返回 300 个文件）；无 diff {} 个。分支关系：{}。",
            commits.len(),
            total,
            included,
            files.len(),
            missing_patch,
            if status.is_empty() {
                "提交相同，仅发布元数据变化"
            } else {
                &status
            }
        );
        // Commit messages alone can exceed the budget; explicitly mark incomplete evidence.
        if input.len() > 60000 {
            let mut end = 60000;
            while !input.is_char_boundary(end) {
                end -= 1;
            }
            input.truncate(end);
            input.push_str("\n[材料达到大小上限，已截断]");
        }
        input.push_str(&format!(
            "\n覆盖范围：{coverage}\n每个文件最多提供 8000 字符 diff，未覆盖部分不得推断。"
        ));
        Ok((input, coverage))
    }
}
