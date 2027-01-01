// The instance on the page: label and endpoint, the engine's health chip, two tabs — Ask (a question box, the verified
// answer card: probe · results gate · latency · results, or the refusal card with its reason) and Catalog (the probe
// menu). Read alone shows health and the catalog; asking needs the ask tick.
import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ErrorLine,
	InputRow,
	type MakeProps,
	RowList,
	type ThingViewProps,
	thingPage,
	useAction,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { InstanceKind, InstanceView } from "./contract.ts";
import { messages } from "./messages.ts";

type AnswerT = {
	mode: string;
	probe?: string;
	resultsGate: string;
	refusalReason?: string;
	refusal?: unknown;
	durationMs?: number;
	results?: unknown;
	requestId?: string;
	probeCached?: boolean;
	truncated?: unknown;
	freshnessGate?: string;
	freshness?: unknown;
	dataAsOf?: string;
	summary?: string;
	headline?: unknown;
	warnings?: unknown;
	codeHash?: string;
	cached?: boolean;
	cachedAt?: string;
	checkedAt?: string;
	ageS?: number;
	timeout?: boolean;
	staleProbe?: string;
	suggestions?: unknown;
	audit?: unknown;
};
type RefusalT = {
	hint?: unknown;
	retryable?: unknown;
	next_actions?: unknown;
	missing_args?: unknown;
};
type HealthT = { ok: boolean; ready: boolean; degraded: boolean; probes: number };
type ProbeT = { name?: string; description?: string; triggers?: string[] };

export default defineFacet((_host, self) => {
	thingPage(self, InstanceKind, {
		title: messages.message("kindTitle"),
		icon: AddIcon,
		make: { component: InstanceMake },
		views: [
			{
				id: InstanceView,
				title: messages.message("view"),
				area: "main",
				component: InstanceScreen,
				read: ["label", "url"],
			},
		],
	});
	self.contribute(Translations, messages.translations);
});

/** The make step: the instance's HTTP API base and a label — tells the make frame when it is ready. */
function InstanceMake({ onState, prefill }: MakeProps<{ url: string; label?: string }>) {
	const { t } = useMessages(messages);
	const [url, setUrl] = useState(prefill?.url ?? "");
	const [label, setLabel] = useState(prefill?.label ?? "");
	const u = url.trim();
	const l = label.trim().slice(0, 120);
	const validUrl = (() => {
		try {
			const parsed = new URL(u);
			return parsed.protocol === "http:" || parsed.protocol === "https:";
		} catch {
			return false;
		}
	})();
	useMakeState(
		onState,
		() =>
			u.length < 8
				? { kind: "missing", line: t("makeMissingUrl") }
				: !validUrl
					? { kind: "missing", line: t("makeInvalidUrl") }
					: { kind: "ready", input: { url: u, label: l } },
		[u, l, t, validUrl],
	);
	return (
		<RowList>
			<InputRow
				data={{ "data-neuralosd-url": "" }}
				label={t("makeUrl")}
				onChange={setUrl}
				placeholder={t("makeUrlPlaceholder")}
				value={url}
			/>
			<InputRow
				data={{ "data-neuralosd-label": "" }}
				label={t("makeLabel")}
				onChange={setLabel}
				placeholder={t("makeLabelPlaceholder")}
				value={label}
			/>
		</RowList>
	);
}

/** An instance: health chip, Ask (question → verified answer or refusal) and Catalog tabs. */
function InstanceScreen({ held }: ThingViewProps<typeof InstanceKind, ["label", "url"]>) {
	const { label, url } = held.data;
	const read = held.can.read;
	const ask = held.can.ask;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [tab, setTab] = useState<"ask" | "catalog">("ask");
	const [question, setQuestion] = useState("");
	const [answer, setAnswer] = useState<AnswerT | null>(null);
	const [health, setHealth] = useState<HealthT | null>(null);
	const [catalog, setCatalog] = useState<ProbeT[] | null>(null);
	const [loading, setLoading] = useState(read !== undefined);
	const [loadError, setLoadError] = useState<string | null>(null);

	const load = async () => {
		if (read === undefined) {
			setLoading(false);
			return;
		}
		setLoading(true);
		setLoadError(null);
		const failures: string[] = [];
		const h = await action.overlap((ctx) => read.health({}, ctx));
		if (h.kind === "done") setHealth(h.value as HealthT);
		else if (h.kind === "failed") failures.push(h.error);
		const c = await action.overlap((ctx) => read.catalog({}, ctx));
		if (c.kind === "done") {
			setCatalog(((Array.isArray(c.value) ? c.value : []) as ProbeT[]) ?? []);
		} else if (c.kind === "failed") {
			setCatalog(null);
			failures.push(c.error);
		}
		if (failures.length) setLoadError(failures.join(" · "));
		setLoading(false);
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: load once, when the read tick is there
	useEffect(() => {
		void load();
	}, []);

	const onAsk = async (refresh = false) => {
		const q = question.trim();
		if (q === "" || ask === undefined) return;
		setAnswer(null);
		const r = await action.run((ctx) => ask.query(refresh ? { question: q, refresh: true } : { question: q }, ctx));
		if (r.kind === "done") setAnswer(r.value as AnswerT);
	};

	const healthText = (h: HealthT) =>
		`${h.ready ? t("healthReady") : h.degraded ? t("healthDegraded") : t("healthDown")} · ${h.probes} ${t("probes")}`;

	return (
		<Stack gap="small">
			<Text data-instance-label>{label || t("unnamed")}</Text>
			<Text data-instance-url>{url}</Text>
			{health !== null ? (
				<Text data-instance-health>{healthText(health)}</Text>
			) : read !== undefined && !loading ? (
				<Text data-instance-health-unavailable>{t("healthUnavailable")}</Text>
			) : null}
			<Stack gap="small">
				<Button
					data-tab-ask
					hierarchy={tab === "ask" ? "secondary" : "tertiary"}
					aria-pressed={tab === "ask"}
					onClick={() => setTab("ask")}
				>
					{t("tabAsk")}
				</Button>
				<Button
					data-tab-catalog
					hierarchy={tab === "catalog" ? "secondary" : "tertiary"}
					aria-pressed={tab === "catalog"}
					onClick={() => setTab("catalog")}
				>
					{t("tabCatalog")}
				</Button>
			</Stack>
			{tab === "ask" && (
				<Stack gap="small">
					{ask === undefined ? (
						<Text data-ask-unavailable>{t("noAsk")}</Text>
					) : (
						<>
							<input
								data-ask-question
								aria-label={t("askPlaceholder")}
								placeholder={t("askPlaceholder")}
								value={question}
								onChange={(e) => setQuestion(e.currentTarget.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && !e.nativeEvent.isComposing) {
										e.preventDefault();
										void onAsk();
									}
								}}
							/>
							<Button
								data-ask-submit
								pending={action.pending}
								disabled={question.trim() === ""}
								onClick={() => void onAsk()}
							>
								{t("askButton")}
							</Button>
							<Button
								data-ask-refresh
								hierarchy="tertiary"
								pending={action.pending}
								disabled={question.trim() === ""}
								onClick={() => void onAsk(true)}
							>
								{t("askRefreshButton")}
							</Button>
						</>
					)}
					{answer !== null &&
						(answer.mode === "refused" ? (
							<Stack gap="small">
								<Text data-answer-refused>{`${t("refused")} — ${answer.refusalReason ?? "refused"}`}</Text>
								{(() => {
									const r =
										answer.refusal !== null && typeof answer.refusal === "object"
											? (answer.refusal as RefusalT)
											: null;
									if (r === null) return null;
									const hint = typeof r.hint === "string" ? r.hint.trim() : "";
									const missing = Array.isArray(r.missing_args)
										? r.missing_args
												.map((m) =>
													m !== null &&
													typeof m === "object" &&
													typeof (m as { name?: unknown }).name === "string"
														? (m as { name: string }).name
														: "",
												)
												.filter((x) => x !== "")
										: [];
									const next = Array.isArray(r.next_actions)
										? r.next_actions.filter((x): x is string => typeof x === "string" && x !== "")
										: [];
									return (
										<>
											{hint !== "" && <Text data-answer-refusal-hint>{`${t("refusalHint")}: ${hint}`}</Text>}
											{missing.length > 0 && (
												<Text
													data-answer-refusal-missing
												>{`${t("refusalMissing")}: ${missing.join(", ")}`}</Text>
											)}
											{next.length > 0 && (
												<Text data-answer-refusal-next>{`${t("refusalNext")}: ${next.join(", ")}`}</Text>
											)}
										</>
									);
								})()}
								{answer.staleProbe !== undefined && (
									<Text data-answer-stale-probe>{`${t("staleAnswer")}: ${answer.staleProbe}`}</Text>
								)}
								{Array.isArray(answer.suggestions) && answer.suggestions.length > 0 && (
									<Text data-answer-suggestions>
										{`${t("suggestions")}: ${answer.suggestions
											.map((s: unknown) =>
												typeof s === "string"
													? s
													: s !== null &&
															typeof s === "object" &&
															typeof (s as { probe?: unknown }).probe === "string"
														? (s as { probe: string }).probe
														: "",
											)
											.filter((x) => x !== "")
											.join(", ")}`}
									</Text>
								)}
							</Stack>
						) : (
							<Stack gap="small">
								{answer.summary !== undefined && <Text data-answer-summary>{answer.summary}</Text>}
								<Text data-answer-probe>{`${t("probe")}: ${answer.probe ?? "—"}`}</Text>
								<Text data-answer-gate>{`${t("gate")}: ${answer.resultsGate}`}</Text>
								{(() => {
									const f =
										answer.freshness !== null && typeof answer.freshness === "object"
											? (answer.freshness as { state?: unknown; age_seconds?: unknown })
											: null;
									const st = f !== null && typeof f.state === "string" ? f.state : "";
									if (st === "" && answer.freshnessGate === undefined) return null;
									const age = f !== null && typeof f.age_seconds === "number" ? ` · ${f.age_seconds}s` : "";
									const gateTxt =
										answer.freshnessGate !== undefined
											? ` · ${t("freshnessGate")}: ${answer.freshnessGate}`
											: "";
									return (
										<Text data-answer-freshness>{`${t("freshness")}: ${st || "?"}${gateTxt}${age}`}</Text>
									);
								})()}
								{answer.dataAsOf !== undefined && (
									<Text data-answer-data-asof>{`${t("dataAsOf")}: ${answer.dataAsOf}`}</Text>
								)}
								{answer.cached === true && <Text data-answer-cache>{t("cachedAnswer")}</Text>}
								{answer.timeout === true && <Text data-answer-timeout>{t("timedOut")}</Text>}
								{Array.isArray(answer.warnings) && answer.warnings.length > 0 && (
									<Text data-answer-warnings>{`${t("warnings")}: ${answer.warnings.length}`}</Text>
								)}
								{answer.probeCached === true && <Text data-answer-cached>{t("probeCached")}</Text>}
								{answer.truncated !== undefined && answer.truncated !== null && (
									<Text data-answer-truncated>
										{`${t("truncated")}${
											answer.truncated !== null &&
											typeof answer.truncated === "object" &&
											typeof (answer.truncated as { why?: unknown }).why === "string"
												? ` (${(answer.truncated as { why: string }).why})`
												: ""
										}`}
									</Text>
								)}
								{answer.durationMs !== undefined && (
									<Text data-answer-latency>{`${t("latency")}: ${answer.durationMs} ms`}</Text>
								)}
								<details>
									<summary>{t("results")}</summary>
									<pre>{JSON.stringify(answer.results ?? null, null, 2)}</pre>
								</details>
							</Stack>
						))}
				</Stack>
			)}
			{tab === "catalog" &&
				(loading ? (
					<Text>{t("catalogLoading")}</Text>
				) : catalog === null ? (
					<Text data-catalog-unavailable>{t("catalogUnavailable")}</Text>
				) : catalog.length === 0 ? (
					<Text>{t("catalogEmpty")}</Text>
				) : (
					catalog.map((p, i) => (
						<Stack key={p.name ?? i} gap="small">
							<Text data-catalog-probe={p.name}>{`${p.name ?? "?"} — ${p.description ?? ""}`}</Text>
							{Array.isArray(p.triggers) && p.triggers.length > 0 && (
								<Text data-catalog-triggers>
									{`${t("catalogAsk")} ${p.triggers
										.slice(0, 5)
										.map((x) => `\u201c${x}\u201d`)
										.join(", ")}`}
								</Text>
							)}
						</Stack>
					))
				))}
			<ErrorLine text={loadError ?? action.error} />
		</Stack>
	);
}
