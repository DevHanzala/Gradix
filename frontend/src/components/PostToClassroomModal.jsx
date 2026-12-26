import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { FaChalkboardTeacher, FaChevronDown, FaChevronUp, FaSyncAlt } from "react-icons/fa";
import {
  fetchClassroomGradeLogApi,
  fetchClassroomPostingsApi,
  fetchMyClassroomLinksApi,
  postAssessmentToClassroomApi,
  syncClassroomGradesApi,
  updateClassroomPostingApi,
} from "../api/classroom.api.js";
import { errorMessage } from "../utils/forms.js";
import { formatDateTime, formatNumber } from "../utils/format.js";
import { Alert, Badge, Button, Checkbox, EmptyState, Modal, Select, SkeletonList } from "./ui";

const LOG_TONE = { synced: "success", failed: "danger", pending: "warning", not_in_course: "neutral" };

/** Picks linked classes to post an assessment to, and manages existing postings' sync settings. */
function PostToClassroomModal({ isOpen, onClose, assessmentId }) {
  const { t } = useTranslation();
  const [links, setLinks] = useState(null);
  const [postings, setPostings] = useState(null);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState([]);
  const [syncMode, setSyncMode] = useState("manual");
  const [gradeBasis, setGradeBasis] = useState("adjusted");
  const [gradeMode, setGradeMode] = useState("draft");
  const [posting, setPosting] = useState(false);
  const [openLog, setOpenLog] = useState(null);
  const [logs, setLogs] = useState({});
  const [syncingId, setSyncingId] = useState(null);

  const load = () => {
    setError(null);
    Promise.all([fetchMyClassroomLinksApi(), fetchClassroomPostingsApi(assessmentId)])
      .then(([linksRes, postingsRes]) => {
        setLinks(linksRes.data.data);
        setPostings(postingsRes.data.data);
      })
      .catch((e) => setError(errorMessage(e, t("detail.classroom.loadFailed"))));
  };

  useEffect(() => {
    if (!isOpen) return;
    setLinks(null);
    setPostings(null);
    setSelected([]);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, assessmentId]);

  const toggle = (linkId) => setSelected((s) => (s.includes(linkId) ? s.filter((id) => id !== linkId) : [...s, linkId]));

  const post = async () => {
    setPosting(true);
    try {
      await postAssessmentToClassroomApi(assessmentId, { courseLinkIds: selected, syncMode, gradeBasis, gradeMode });
      toast.success(t("detail.classroom.postedToast"));
      setSelected([]);
      load();
    } catch (e) {
      toast.error(errorMessage(e, t("detail.classroom.postFailed")));
    } finally {
      setPosting(false);
    }
  };

  const updatePosting = async (postingId, patch) => {
    try {
      await updateClassroomPostingApi(postingId, patch);
      load();
    } catch (e) {
      toast.error(errorMessage(e, t("detail.classroom.updateFailed")));
    }
  };

  const loadLog = (postingId) => fetchClassroomGradeLogApi(postingId).then((res) => setLogs((l) => ({ ...l, [postingId]: res.data.data })));

  const toggleLog = (postingId) => {
    if (openLog === postingId) {
      setOpenLog(null);
      return;
    }
    setOpenLog(postingId);
    if (!logs[postingId]) loadLog(postingId);
  };

  const syncGrades = async (postingId) => {
    setSyncingId(postingId);
    try {
      await syncClassroomGradesApi(postingId);
      toast.success(t("detail.classroom.gradesSyncedToast"));
      setOpenLog(postingId);
      await loadLog(postingId);
    } catch (e) {
      toast.error(errorMessage(e, t("detail.classroom.gradesSyncFailed")));
    } finally {
      setSyncingId(null);
    }
  };

  const postedLinkIds = new Set((postings || []).map((p) => p.course_link_id));
  const availableLinks = (links || []).filter((l) => !postedLinkIds.has(l.id));

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t("detail.classroom.title")} size="lg">
      {error ? (
        <Alert tone="danger">{error}</Alert>
      ) : !links || !postings ? (
        <SkeletonList rows={3} />
      ) : (
        <div className="space-y-6">
          {postings.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-ink">{t("detail.classroom.posted")}</h3>
              <ul className="space-y-3">
                {postings.map((p) => (
                  <li key={p.id} className="rounded-card border border-line p-3">
                    <p className="font-medium text-ink">{p.group_name}</p>
                    <p className="mb-2 text-sm text-ink-muted">
                      {t("detail.classroom.maxPoints", { points: formatNumber(p.max_points) })}
                      {p.due_at ? ` · ${t("detail.classroom.due", { date: formatDateTime(p.due_at) })}` : ""}
                    </p>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <Select
                        label={t("detail.classroom.syncMode")}
                        value={p.sync_mode}
                        onChange={(e) => updatePosting(p.id, { syncMode: e.target.value })}
                        options={[
                          { value: "manual", label: t("detail.classroom.syncManual") },
                          { value: "automatic", label: t("detail.classroom.syncAutomatic") },
                        ]}
                      />
                      <Select
                        label={t("detail.classroom.gradeBasis")}
                        value={p.grade_basis}
                        onChange={(e) => updatePosting(p.id, { gradeBasis: e.target.value })}
                        options={[
                          { value: "adjusted", label: t("detail.classroom.gradeBasisAdjusted") },
                          { value: "raw", label: t("detail.classroom.gradeBasisRaw") },
                        ]}
                      />
                      <Select
                        label={t("detail.classroom.gradeMode")}
                        value={p.grade_mode}
                        onChange={(e) => updatePosting(p.id, { gradeMode: e.target.value })}
                        options={[
                          { value: "draft", label: t("detail.classroom.gradeModeDraft") },
                          { value: "assigned", label: t("detail.classroom.gradeModeAssigned") },
                        ]}
                      />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <Button variant="secondary" icon={FaSyncAlt} loading={syncingId === p.id} onClick={() => syncGrades(p.id)}>
                        {t("detail.classroom.syncGradesButton")}
                      </Button>
                      <button
                        type="button"
                        className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary-700 hover:underline"
                        onClick={() => toggleLog(p.id)}
                      >
                        {openLog === p.id ? <FaChevronUp aria-hidden="true" /> : <FaChevronDown aria-hidden="true" />}
                        {t("detail.classroom.viewLog")}
                      </button>
                    </div>
                    {openLog === p.id && (
                      <div className="mt-3 border-t border-line pt-3">
                        {!logs[p.id] ? (
                          <SkeletonList rows={2} />
                        ) : logs[p.id].length === 0 ? (
                          <p className="text-sm text-ink-subtle">{t("detail.classroom.noLogYet")}</p>
                        ) : (
                          <ul className="space-y-2">
                            {logs[p.id].map((row) => (
                              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                                <span className="text-ink">
                                  {row.student_name} <span className="text-ink-subtle">({row.student_email})</span>
                                </span>
                                <span className="flex items-center gap-2">
                                  {row.reason && <span className="text-ink-subtle">{row.reason}</span>}
                                  <Badge tone={LOG_TONE[row.status]}>{t(`detail.classroom.logStatus.${row.status}`)}</Badge>
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <h3 className="mb-2 text-sm font-semibold text-ink">{t("detail.classroom.postToMore")}</h3>
            {availableLinks.length === 0 ? (
              <EmptyState icon={FaChalkboardTeacher} title={t("detail.classroom.noMoreClasses")} />
            ) : (
              <>
                <div className="mb-4 space-y-1">
                  {availableLinks.map((l) => (
                    <Checkbox key={l.id} label={l.group_name} checked={selected.includes(l.id)} onChange={() => toggle(l.id)} />
                  ))}
                </div>
                <div className="mb-4 grid gap-2 sm:grid-cols-3">
                  <Select
                    label={t("detail.classroom.syncMode")}
                    value={syncMode}
                    onChange={(e) => setSyncMode(e.target.value)}
                    options={[
                      { value: "manual", label: t("detail.classroom.syncManual") },
                      { value: "automatic", label: t("detail.classroom.syncAutomatic") },
                    ]}
                  />
                  <Select
                    label={t("detail.classroom.gradeBasis")}
                    value={gradeBasis}
                    onChange={(e) => setGradeBasis(e.target.value)}
                    options={[
                      { value: "adjusted", label: t("detail.classroom.gradeBasisAdjusted") },
                      { value: "raw", label: t("detail.classroom.gradeBasisRaw") },
                    ]}
                  />
                  <Select
                    label={t("detail.classroom.gradeMode")}
                    value={gradeMode}
                    onChange={(e) => setGradeMode(e.target.value)}
                    options={[
                      { value: "draft", label: t("detail.classroom.gradeModeDraft") },
                      { value: "assigned", label: t("detail.classroom.gradeModeAssigned") },
                    ]}
                  />
                </div>
                <Button loading={posting} disabled={selected.length === 0} onClick={post}>
                  {t("detail.classroom.postButton")}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

export default PostToClassroomModal;
