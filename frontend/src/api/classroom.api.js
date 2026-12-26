import apiClient from "../lib/apiClient.js";

export const fetchClassroomEnabledApi = () => apiClient.get("/integrations/google-classroom/enabled");
export const fetchClassroomStatusApi = () => apiClient.get("/integrations/google-classroom/status");
export const getClassroomConnectUrlApi = () => apiClient.get("/integrations/google-classroom/connect");
export const disconnectClassroomApi = () => apiClient.post("/integrations/google-classroom/disconnect");
