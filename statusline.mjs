#!/usr/bin/env node
import path from "path";
import { execSync } from "child_process";

let input = "";

// ── ANSI color helpers ────────────────────────────────────────────────────────
const c = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    // 256-color foreground: \x1b[38;5;Nm
    blue: "\x1b[38;5;117m", // #7dcfff – project name
    purple: "\x1b[38;5;183m", // #bb9af7 – branch / tools
    green: "\x1b[38;5;150m", // #9ece6a – diff add / ready state
    red: "\x1b[38;5;210m", // #f7768e – diff del / output tokens
    yellow: "\x1b[38;5;215m", // #e0af68 – model name / thinking
    cyan: "\x1b[38;5;116m", // #73daca – input tokens / working
    barFill: "\x1b[38;5;111m", // #7aa2f7 – context bar fill
    barMid: "\x1b[38;5;214m", // amber   – bar fill when >70%
    barHot: "\x1b[38;5;203m", // red     – bar fill when >90%
    barEmpty: "\x1b[38;5;238m", // dark gray – bar empty
    muted: "\x1b[38;5;61m", // separator / punctuation
    dimWhite: "\x1b[38;5;246m", // labels
    stateBg: "\x1b[48;5;235m", // state badge bg
};

// Strip ANSI escape codes so we can measure printable length
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

// Build a line with left and right parts, padded to terminal width
function spaceBetween(left, right, width = 80, pad = 0) {
    const leftLen = stripAnsi(left).length;
    const rightLen = stripAnsi(right).length;
    const gap = Math.max(
        1,
        width - leftLen - (pad ? rightLen + pad : rightLen)
    );
    return left + " ".repeat(gap) + right;
}

// ── Utility ───────────────────────────────────────────────────────────────────
function formatCount(number) {
    return new Intl.NumberFormat("en-US", {
        notation: "compact",
        compactDisplay: "short",
        maximumFractionDigits: 1,
    }).format(number);
}

const getProjectRoot = (dirPath = "") => {
    if (!dirPath) return "";
    return dirPath.replace(/\\+/g, "/").split("/").at(-1) ?? "";
};

function getGitDiffSummary(repoPath) {
    try {
        const cleanPath = path.resolve(repoPath);
        const output = execSync(`git -C "${cleanPath}" diff HEAD --numstat`, {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"], // Prevent git errors from bleeding into TUI
        });
        if (!output.trim()) return { added: 0, deleted: 0 };

        let totalAdded = 0,
            totalDeleted = 0;
        for (const line of output.trim().split("\n")) {
            const [added, deleted] = line.split("\t");
            if (!isNaN(added)) totalAdded += parseInt(added, 10);
            if (!isNaN(deleted)) totalDeleted += parseInt(deleted, 10);
        }
        return { added: totalAdded, deleted: totalDeleted };
    } catch {
        return { added: 0, deleted: 0 };
    }
}

// ── Context bar ───────────────────────────────────────────────────────────────
function buildContextBar(pct) {
    const filled = Math.floor((pct * 20) / 100);
    const barColor = pct > 90 ? c.barHot : pct > 70 ? c.barMid : c.barFill;
    return (
        barColor +
        "⣿".repeat(filled) +
        c.barEmpty +
        "░".repeat(20 - filled) +
        c.reset
    );
}

// ── Main ──────────────────────────────────────────────────────────────────────
process.stdin.on("data", (chunk) => (input += chunk));

process.stdin.on("end", () => {
    try {
        const data = JSON.parse(input);

        // ── Extract Antigravity State ──
        const termWidth = data.terminal_width || process.stdout.columns || 80;
        const workspaceRoot = getProjectRoot(
            data.workspace?.current_dir || data.cwd
        );
        const branchName = data.vcs?.branch || "unknown";
        const diff = getGitDiffSummary(data.cwd);
        const model = data.model?.display_name ?? "?";
        const agentState = data.agent_state || "idle";

        const contextPct = Math.floor(
            data.context_window?.used_percentage || 0
        );
        const totalInputTokens = formatCount(
            data.context_window?.total_input_tokens ?? 0
        );
        const totalOutputTokens = formatCount(
            data.context_window?.total_output_tokens ?? 0
        );

        const currentInputTokens = formatCount(
            data.context_window?.current_usage?.input_tokens ?? 0
        );
        const currentOutputTokens = formatCount(
            data.context_window?.current_usage?.output_tokens ?? 0
        );
        const cacheCreation = formatCount(
            data.context_window?.current_usage?.cache_creation_input_tokens ?? 0
        );
        const cacheRead = formatCount(
            data.context_window?.current_usage?.cache_read_input_tokens ?? 0
        );

        const tasksCount = Array.isArray(data.background_tasks)
            ? data.background_tasks.length
            : 0;
        const artifactsCount = Array.isArray(data.artifacts)
            ? data.artifacts.length
            : 0;
        const sandboxEnabled = data.sandbox?.enabled ?? false;

        // ── Formatters ──
        const sep = `${c.muted} ⏽ ${c.reset}`;
        const dot = `${c.muted} · ${c.reset}`;

        // Map AGY state to UI labels
        let stateLabel = "";
        switch (agentState) {
            case "idle":
                stateLabel = `${c.green}● READY${c.reset}`;
                break;
            case "thinking":
                stateLabel = `${c.yellow}◆ THINKING${c.reset}`;
                break;
            case "working":
                stateLabel = `${c.cyan}⚙ WORKING${c.reset}`;
                break;
            case "tool_use":
                stateLabel = `${c.purple}🔧 TOOL${c.reset}`;
                break;
            default:
                stateLabel = `${c.dimWhite}⏳ INIT${c.reset}`;
        }

        const currentStats = [
            `${c.red}▼ ${currentInputTokens}${c.reset}`,
            `${c.green}▲ ${currentOutputTokens}${c.reset}`,
            `${c.yellow}\udb80\uddba ${cacheCreation}${c.reset}`,
            `${c.green}\udb86\udd1f ${cacheRead}${c.reset}`,
        ];

        // ── Row 1 ────────────────────────────────────────────────────────────────
        const diffStr =
            diff.added > 0 || diff.deleted > 0
                ? `${c.green}+${diff.added}${c.reset} ${c.red}-${diff.deleted}${c.reset}`
                : `${c.dimWhite}clean${c.reset}`;

        const r1left = [
            `${c.stateBg} ${stateLabel} ${c.reset}`,
            `${c.bold}${c.blue}${workspaceRoot}${c.reset}`,
        ]
            .filter(Boolean)
            .join(sep);

        const r1right = [diffStr, `${c.purple} ${branchName}${c.reset}`]
            .filter(Boolean)
            .join(sep);

        // ── Row 2 ────────────────────────────────────────────────────────────────
        const r2left = [
            `${c.yellow}${model}${c.reset}`,
            `${buildContextBar(contextPct)} ${c.barFill}${contextPct}%${c.reset}`,
        ].join(sep);

        const r2right = [
            `${c.cyan}▼ ${totalInputTokens}${c.reset} ${c.red}▲ ${totalOutputTokens}${c.reset}`,
            sandboxEnabled
                ? `${c.green}Sandbox: ON${c.reset}`
                : `${c.dimWhite}Sandbox: OFF${c.reset}`,
        ].join(sep);

        // ── Row 3 (Current / AGY Details) ────────────────────────────────────────
        const r3left = `${c.yellow}Current:${c.reset} ${currentStats.join(sep)}`;
        const r3right = [
            `${c.dimWhite}Tasks: ${c.bold}${c.blue}${tasksCount}${c.reset}`,
            `${c.dimWhite}Artifacts: ${c.bold}${c.blue}${artifactsCount}${c.reset}`,
        ].join(sep);

        // ── Render ───────────────────────────────────────────────────────────────
        console.log(spaceBetween(r1left, r1right, termWidth));
        console.log(c.muted + "─".repeat(termWidth) + c.reset);
        console.log(spaceBetween(r2left, r2right, termWidth));
        console.log(c.muted + "─".repeat(termWidth) + c.reset);
        console.log(spaceBetween(r3left, r3right, termWidth, -1));
        console.log(c.muted + "─".repeat(termWidth) + c.reset);
    } catch (err) {
        // Fallback so TUI doesn't explode if parsing fails
        console.log(`${c.red}Error rendering status line${c.reset}`);
    }
});
