import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { FaCheckCircle, FaExclamationTriangle, FaGoogle } from "react-icons/fa";
import { fetchClassroomStatusApi, getClassroomConnectUrlApi, disconnectClassroomApi } from "../api/classroom.api.js";
import { errorMessage } from "../utils/forms.js";
import { Alert, Button, Card, CardBody, CardHeader, Modal, Skeleton } from "./ui";

/**
 * Instructor-only: connect/reconnect/disconnect the Google account used by the
 * Google Classroom integration. Renders nothing when the server has no
 * GOOGLE_CLIENT_ID configured, so the feature is invisible when it is off.
 */
function GoogleClassroomCard() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [state, setState] = useState(null); // { enabled, connection } | null (loading)
  const [error, setError] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setState((await fetchClassroomStatusApi()).data.data);
    } catch (e) {
      setError(errorMessage(e, t("profile.classroom.loadFailed")));
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const result = searchParams.get("classroom");
    if (!result) return;
    if (result === "connected") {
      toast.success(searchParams.get("classroomScopeWarning") ? t("profile.classroom.connectedScopeWarning") : t("profile.classroom.connected"));
      load();
    } else if (result === "error") {
      toast.error(t("profile.classroom.connectFailed"));
    }
    searchParams.delete("classroom");
    searchParams.delete("classroomScopeWarning");
    setSearchParams(searchParams, { replace: true });
    // Only react to the redirect once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async () => {
    setConnecting(true);
    try {
      const { url } = (await getClassroomConnectUrlApi()).data.data;
      window.location.href = url;
    } catch (e) {
      toast.error(errorMessage(e, t("profile.classroom.connectFailed")));
      setConnecting(false);
    }
  };

  const disconnect = async () => {
    try {
      await disconnectClassroomApi();
      toast.success(t("profile.classroom.disconnected"));
      await load();
    } catch (e) {
      toast.error(errorMessage(e, t("profile.classroom.disconnectFailed")));
    }
  };

  if (state && !state.enabled) return null;

  return (
    <>
      <Card>
        <CardHeader title={t("profile.classroom.title")} description={t("profile.classroom.description")} />
        <CardBody>
          {error ? (
            <Alert tone="danger" action={<Button variant="secondary" onClick={load}>{t("common.tryAgain")}</Button>}>
              {error}
            </Alert>
          ) : !state ? (
            <Skeleton className="h-16 w-full" />
          ) : !state.connection ? (
            <div className="space-y-4">
              <p className="text-ink-muted">{t("profile.classroom.notConnected")}</p>
              <Button icon={FaGoogle} loading={connecting} onClick={connect}>
                {t("profile.classroom.connect")}
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">{t("profile.classroom.connectedAs")}</dt>
                  <dd dir="ltr" className="font-medium text-ink">{state.connection.googleEmail}</dd>
                </div>
              </dl>
              {state.connection.status === "needs_reconnect" ? (
                <Alert tone="warning" title={t("profile.classroom.needsReconnect")}>
                  {t("profile.classroom.needsReconnectHint")}
                </Alert>
              ) : (
                <Alert tone="success">
                  <span className="flex items-center gap-2">
                    <FaCheckCircle aria-hidden="true" />
                    {t("profile.classroom.connectedOk")}
                  </span>
                </Alert>
              )}
              {state.connection.missingScopes?.length > 0 && (
                <Alert tone="warning" title={t("profile.classroom.missingScopesTitle")}>
                  {t("profile.classroom.missingScopesHint")}
                </Alert>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  icon={FaGoogle}
                  variant={state.connection.status === "needs_reconnect" || state.connection.missingScopes?.length > 0 ? "primary" : "secondary"}
                  loading={connecting}
                  onClick={connect}
                >
                  {state.connection.status === "needs_reconnect" ? t("profile.classroom.reconnect") : t("profile.classroom.reconnectAnyway")}
                </Button>
                <Button variant="danger" icon={FaExclamationTriangle} onClick={() => setConfirmingDisconnect(true)}>
                  {t("profile.classroom.disconnect")}
                </Button>
              </div>
            </div>
          )}
        </CardBody>
      </Card>

      <Modal
        isOpen={confirmingDisconnect}
        onClose={() => setConfirmingDisconnect(false)}
        type="warning"
        title={t("profile.classroom.disconnectTitle")}
        onConfirm={disconnect}
        confirmText={t("profile.classroom.disconnect")}
        confirmVariant="danger"
      >
        {t("profile.classroom.disconnectBody")}
      </Modal>
    </>
  );
}

export default GoogleClassroomCard;
