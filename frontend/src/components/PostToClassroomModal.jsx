import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { FaChalkboardTeacher } from "react-icons/fa";
import {
  fetchClassroomPostingsApi,
  fetchMyClassroomLinksApi,
  postAssessmentToClassroomApi,
  updateClassroomPostingApi,
} from "../api/classroom.api.js";
import { errorMessage } from "../utils/forms.js";
import { formatDateTime, formatNumber } from "../utils/format.js";
import { Alert, Button, Checkbox, EmptyState, Modal, Select, SkeletonList } from "./ui";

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
