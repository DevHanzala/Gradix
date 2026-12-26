import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { FaCheckCircle, FaChalkboardTeacher } from "react-icons/fa";
import { fetchClassroomCoursesApi, importClassroomCourseApi } from "../api/classroom.api.js";
import { errorMessage } from "../utils/forms.js";
import { formatNumber } from "../utils/format.js";
import { Alert, Button, EmptyState, Modal, SkeletonList } from "./ui";

/** Instructor picks one of their active Google Classroom courses to import as a Gradix group. */
function ImportClassroomModal({ isOpen, onClose, onImported }) {
  const { t } = useTranslation();
  const [courses, setCourses] = useState(null);
  const [error, setError] = useState(null);
  const [importingId, setImportingId] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setCourses(null);
    fetchClassroomCoursesApi()
      .then((res) => setCourses(res.data.data))
      .catch((e) => setError(errorMessage(e, t("groups.classroom.importLoadFailed"))));
  }, [isOpen, t]);

  const importCourse = async (course) => {
    setImportingId(course.googleCourseId);
    try {
      const res = (await importClassroomCourseApi(course.googleCourseId)).data.data;
      const { roster } = res;
      toast.success(
        t("groups.classroom.importedToast", {
          name: course.name,
          added: formatNumber(roster.added),
          removed: formatNumber(roster.removed),
        })
      );
      onImported(res.groupId);
    } catch (e) {
      toast.error(errorMessage(e, t("groups.classroom.importFailed")));
    } finally {
      setImportingId(null);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t("groups.classroom.importModalTitle")} size="lg">
      {error ? (
        <Alert tone="danger">{error}</Alert>
      ) : !courses ? (
        <SkeletonList rows={3} />
      ) : courses.length === 0 ? (
        <EmptyState icon={FaChalkboardTeacher} title={t("groups.classroom.noCourses")} />
      ) : (
        <ul className="divide-y divide-line">
          {courses.map((course) => (
            <li key={course.googleCourseId} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="truncate font-medium text-ink">{course.name}</p>
                <p className="text-sm text-ink-muted">
                  {course.section ? `${course.section} · ` : ""}
                  {t("groups.classroom.studentsCount", { count: formatNumber(course.studentCount) })}
                </p>
              </div>
              {course.alreadyImported ? (
                <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-success-700">
                  <FaCheckCircle aria-hidden="true" />
                  {t("groups.classroom.alreadyImported")}
                </span>
              ) : (
                <Button
                  variant="secondary"
                  loading={importingId === course.googleCourseId}
                  disabled={Boolean(importingId) && importingId !== course.googleCourseId}
                  onClick={() => importCourse(course)}
                >
                  {t("groups.classroom.importButton")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export default ImportClassroomModal;
