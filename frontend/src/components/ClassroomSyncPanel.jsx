import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { FaGoogle } from "react-icons/fa";
import { fetchClassroomEnabledApi, fetchClassroomGradeLogApi, fetchClassroomPostingsApi, syncClassroomGradesApi } from "../api/classroom.api.js";
import { errorMessage } from "../utils/forms.js";
import { Alert, Badge, Button, Card, CardBody, CardHeader, SkeletonList } from "./ui";

const LOG_TONE = { synced: "success", failed: "danger", pending: "warning", not_in_course: "neutral" };

/** Read-only Google Classroom sync status for one assessment, shown on its results page. */
function ClassroomSyncPanel({ assessmentId }) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [postings, setPostings] = useState(null);
  const [error, setError] = useState(null);
  const [logs, setLogs] = useState({});
  const [syncingId, setSyncingId] = useState(null);

  const loadLog = (postingId) => fetchClassroomGradeLogApi(postingId).then((res) => setLogs((l) => ({ ...l, [postingId]: res.data.data })));

  const load = () => {
    fetchClassroomPostingsApi(assessmentId)
      .then((res) => {
        setPostings(res.data.data);
        res.data.data.forEach((p) => loadLog(p.id));
      })
      .catch((e) => setError(errorMessage(e, t("analytics.classroom.loadFailed"))));
  };

  useEffect(() => {
    fetchClassroomEnabledApi()
      .then((res) => {
        setEnabled(res.data.data.enabled);
        if (res.data.data.enabled) load();
      })
      .catch(() => setEnabled(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assessmentId]);

  const syncGrades = async (postingId) => {
    setSyncingId(postingId);
    try {
      await syncClassroomGradesApi(postingId);
      await loadLog(postingId);
    } catch (e) {
      toast.error(errorMessage(e, t("analytics.classroom.syncFailed")));
    } finally {
      setSyncingId(null);
    }
  };

  if (!enabled || (postings && postings.length === 0)) return null;

  return (
    <Card className="mb-6">
      <CardHeader title={t("analytics.classroom.title")} description={t("analytics.classroom.description")} />
      <CardBody>
        {error ? (
          <Alert tone="danger">{error}</Alert>
        ) : !postings ? (
          <SkeletonList rows={2} />
        ) : (
          <ul className="space-y-4">
            {postings.map((p) => {
              const log = logs[p.id];
              const counts = (log || []).reduce((acc, row) => ({ ...acc, [row.status]: (acc[row.status] || 0) + 1 }), {});
              return (
                <li key={p.id} className="rounded-card border border-line p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium text-ink">{p.group_name}</p>
                    <Button variant="secondary" icon={FaGoogle} loading={syncingId === p.id} onClick={() => syncGrades(p.id)}>
                      {t("detail.classroom.syncGradesButton")}
                    </Button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {!log ? (
                      <span className="text-sm text-ink-subtle">{t("analytics.classroom.loadingLog")}</span>
                    ) : log.length === 0 ? (
                      <span className="text-sm text-ink-subtle">{t("detail.classroom.noLogYet")}</span>
                    ) : (
                      Object.entries(counts).map(([status, count]) => (
                        <Badge key={status} tone={LOG_TONE[status]}>
                          {t(`detail.classroom.logStatus.${status}`)}: {count}
                        </Badge>
                      ))
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

export default ClassroomSyncPanel;
