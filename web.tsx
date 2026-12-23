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
	durationMs?: number;
	results?: unknown;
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
	useMakeState(
		onState,
		() =>
			u.length < 8 ? { kind: "missing", line: t("makeMissingUrl") } : { kind: "ready", input: { url: u, label: l } },
		[u, l, t],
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

	const load = async () => {
		if (read === undefined) return;
		const h = await action.overlap((ctx) => read.health({}, ctx));
		if (h.kind === "done") setHealth(h.value as HealthT);
		const c = await action.overlap((ctx) => read.catalog({}, ctx));
		if (c.kind === "done") setCatalog(((Array.isArray(c.value) ? c.value : []) as ProbeT[]) ?? []);
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: load once, when the read tick is there
	useEffect(() => {
		void load();
	}, []);

	const onAsk = async () => {
		const q = question.trim();
		if (q === "" || ask === undefined) return;
		setAnswer(null);
		const r = await action.run((ctx) => ask.query({ question: q }, ctx));
		if (r.kind === "done") setAnswer(r.value as AnswerT);
	};

	const healthText = (h: HealthT) =>
		`${h.ready ? t("healthReady") : h.degraded ? t("healthDegraded") : t("healthDown")} · ${h.probes} ${t("probes")}`;

	return (
		<Stack gap="small">
			<Text data-instance-label>{label || t("unnamed")}</Text>
			<Text data-instance-url>{url}</Text>
			{health !== null && <Text data-instance-health>{healthText(health)}</Text>}
			<Stack gap="small">
				<Button data-tab-ask onClick={() => setTab("ask")}>
					{t("tabAsk")}
				</Button>
				<Button data-tab-catalog onClick={() => setTab("catalog")}>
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
								placeholder={t("askPlaceholder")}
								value={question}
								onChange={(e) => setQuestion(e.currentTarget.value)}
							/>
							<Button
								data-ask-submit
								pending={action.pending}
								disabled={question.trim() === ""}
								onClick={() => void onAsk()}
							>
								{t("askButton")}
							</Button>
						</>
					)}
					{answer !== null &&
						(answer.mode === "refused" ? (
							<Text data-answer-refused>{`${t("refused")} — ${answer.refusalReason ?? "refused"}`}</Text>
						) : (
							<Stack gap="small">
								<Text data-answer-probe>{`${t("probe")}: ${answer.probe ?? "—"}`}</Text>
								<Text data-answer-gate>{`${t("gate")}: ${answer.resultsGate}`}</Text>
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
				(catalog === null ? (
					<Text>{t("catalogLoading")}</Text>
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
			<ErrorLine text={action.error} />
		</Stack>
	);
}
