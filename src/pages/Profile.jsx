import React, { useState, useRef } from "react";
import { useSelector, useDispatch } from "react-redux";
import {
  profileUpdateAPI,
  uploadPhotoAPI,
  requestResumeUploadUrlAPI,
  confirmResumeUploadAPI,
  getLatestResumeAPI,
} from "../api/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addUser } from "../redux/userSlice";
import InputField from "../components/InputField";

const MAX_RESUME_BYTES = 5 * 1024 * 1024;

async function computeFileSha256(file) {
  if (!window.crypto?.subtle) return undefined;
  const buffer = await file.arrayBuffer();
  const hashBuffer = await window.crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const Profile = () => {
  const user = useSelector((state) => state.auth.user);
  const dispatch = useDispatch();
  const queryClient = useQueryClient();
  const fileInputRef = useRef(null);
  const resumeInputRef = useRef(null);

  const initialData = {
    firstName: user?.firstName ?? "",
    lastName: user?.lastName ?? "",
    age: user?.age ?? "",
    gender: user?.gender ?? "",
    skills: user?.skills?.join(", ") ?? "",
    about: user?.about ?? "",
    location: user?.location ?? "",
  };

  const [formData, setFormData] = useState(initialData);
  const [selectedFile, setSelectedFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [selectedResume, setSelectedResume] = useState(null);
  const [resumeStep, setResumeStep] = useState("");
  const [resumeError, setResumeError] = useState("");

  // --- Handlers for Text Inputs ---
  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const mutation = useMutation({
    mutationFn: profileUpdateAPI,
    onSuccess: (data) => {
      console.log("Profile updated successfully", data);
      dispatch(addUser(data?.data?.user));
    },
  });

  const handleSubmit = (e) => {
    e.preventDefault();
    const payload = {
      ...formData,
      skills: formData.skills
        .split(",")
        .map((skill) => skill.trim())
        .filter(Boolean),
    };
    mutation.mutate(payload);
  };

  // --- Handlers for Photo Upload ---
  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      setSelectedFile(file);
      setPreviewUrl(URL.createObjectURL(file));
    }
  };

  const photoMutation = useMutation({
    mutationFn: uploadPhotoAPI,
    onSuccess: (data) => {
      dispatch(addUser(data.user)); // Update Redux with new photoUrl
      setSelectedFile(null); // Reset selection state
    },
  });

  const uploadPhoto = () => {
    if (!selectedFile) return;
    const data = new FormData();
    data.append("photo", selectedFile);
    photoMutation.mutate(data);
  };

  // --- Resume PDF (S3 Pre-signed URL Flow) ---
  const { data: latestResumeData, isLoading: isResumeLoading } = useQuery({
    queryKey: ["latestResume"],
    queryFn: getLatestResumeAPI,
    retry: false,
    refetchInterval: (query) => {
      const status = query.state.data?.resume?.status;
      return status === "QUEUED" || status === "PROCESSING" ? 3000 : false;
    },
  });

  const resumeMutation = useMutation({
    mutationFn: async (file) => {
      setResumeError("");
      setResumeStep("Generating S3 upload URL...");
      const sha256 = await computeFileSha256(file);

      const { data: initData } = await requestResumeUploadUrlAPI({
        fileName: file.name,
        contentType: file.type || "application/pdf",
        ...(sha256 ? { sha256 } : {}),
      });

      if (initData.duplicate) {
        return { duplicate: true, resume: initData.resume };
      }

      let confirmPayload = {};

      if (initData.provider === "cloudinary" && initData.cloudinaryUpload) {
        setResumeStep("Uploading PDF directly to Cloudinary...");
        const { uploadUrl, signature, timestamp, apiKey, publicId } = initData.cloudinaryUpload;
        const formData = new FormData();
        formData.append("file", file);
        formData.append("api_key", apiKey);
        formData.append("timestamp", String(timestamp));
        formData.append("signature", signature);
        formData.append("public_id", publicId);

        const cloudRes = await fetch(uploadUrl, {
          method: "POST",
          body: formData,
        });
        if (!cloudRes.ok) {
          throw new Error(`Cloudinary upload failed (${cloudRes.status})`);
        }
        const cloudData = await cloudRes.json();
        confirmPayload = { secureUrl: cloudData.secure_url, bytes: cloudData.bytes };
      } else {
        setResumeStep("Uploading PDF directly to S3...");
        const s3Res = await fetch(initData.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": "application/pdf" },
          body: file,
        });

        if (!s3Res.ok) {
          throw new Error(`S3 upload failed (${s3Res.status})`);
        }
      }

      setResumeStep("Confirming upload...");
      const { data: confirmData } = await confirmResumeUploadAPI(initData.resumeId, confirmPayload);
      return { duplicate: false, resume: confirmData.resume };
    },
    onSuccess: () => {
      setSelectedResume(null);
      setResumeStep("");
      if (resumeInputRef.current) resumeInputRef.current.value = "";
      queryClient.invalidateQueries({ queryKey: ["latestResume"] });
    },
    onError: (err) => {
      setResumeStep("");
      setResumeError(err?.response?.data?.message || err?.message || "Resume upload failed.");
    },
  });

  const handleResumeChange = (e) => {
    const file = e.target.files?.[0];
    setResumeError("");
    if (!file) return;
    if (file.type !== "application/pdf") {
      setResumeError("Only PDF files are allowed.");
      return;
    }
    if (file.size > MAX_RESUME_BYTES) {
      setResumeError("PDF must be 5MB or smaller.");
      return;
    }
    setSelectedResume(file);
  };

  const uploadResume = () => {
    if (!selectedResume || resumeMutation.isPending) return;
    resumeMutation.mutate(selectedResume);
  };

  return (
    <div className="max-w-5xl mx-auto p-4 md:p-6 bg-slate-50 dark:bg-slate-950 min-h-screen transition-colors duration-200">

      {/* Header */}
      <div className="mb-6">
        <h2 className="text-2xl font-bold text-slate-800 dark:text-white transition-colors">Account Settings</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 transition-colors">Manage your profile information and picture.</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">

        {/* LEFT COLUMN: Profile Form */}
        <div className="md:col-span-2 bg-white dark:bg-slate-900 shadow-sm rounded-xl p-5 border border-slate-200 dark:border-slate-800 transition-colors duration-200">
          <h3 className="text-lg font-semibold text-slate-700 dark:text-slate-200 mb-4 pb-2 border-b border-slate-100 dark:border-slate-800 transition-colors">Personal Information</h3>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <InputField label="First Name" type="text" name="firstName" value={formData.firstName} onChange={handleChange} />
              <InputField label="Last Name" type="text" name="lastName" value={formData.lastName} onChange={handleChange} />
            </div>

            <InputField label="About / Bio" type="text" name="about" value={formData.about} onChange={handleChange} placeholder="Tell us about yourself..." />

            <InputField label="Skills (comma separated)" type="text" name="skills" value={formData.skills} onChange={handleChange} placeholder="Nodejs, JavaScript, React" />

            <InputField label="Location" type="text" name="location" value={formData.location} onChange={handleChange} placeholder="e.g. New York, USA" />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1 transition-colors">Gender</label>
                <select
                  name="gender"
                  value={formData.gender}
                  onChange={handleChange}
                  className="w-full p-2 text-sm bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 !text-gray-900 dark:!text-slate-100 rounded-lg focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition-colors outline-none"
                >
                  <option value="">Select</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="others">Other</option>
                </select>
              </div>
              <InputField label="Age" type="number" name="age" value={formData.age} onChange={handleChange} />
            </div>

            <div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between transition-colors">
              <div>
                {mutation.isSuccess && <span className="text-sm text-green-600 dark:text-green-400 font-medium">Profile updated!</span>}
                {mutation.isError && <span className="text-sm text-red-500 dark:text-red-400 font-medium">Update failed.</span>}
              </div>
              <button
                type="submit"
                disabled={mutation.isPending}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 text-white text-sm font-medium rounded-lg active:scale-95 transition-all disabled:opacity-70 disabled:cursor-not-allowed shadow-sm"
              >
                {mutation.isPending ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </form>
        </div>

        {/* RIGHT COLUMN: Profile Picture Card */}
        <div className="md:col-span-1">
          <div className="bg-white dark:bg-slate-900 shadow-sm rounded-xl p-5 border border-slate-200 dark:border-slate-800 flex flex-col items-center text-center sticky top-6 transition-colors duration-200">
            <h3 className="text-lg font-semibold text-slate-700 dark:text-slate-200 mb-4 w-full text-left pb-2 border-b border-slate-100 dark:border-slate-800 transition-colors">Profile Picture</h3>

            <div className="relative group mb-5">
              {/* The Image */}
              <div className="w-32 h-32 rounded-full ring-4 ring-slate-50 dark:ring-slate-800 overflow-hidden bg-slate-100 dark:bg-slate-800 transition-colors">
                <img
                  src={previewUrl || user?.photoUrl || "https://upload.wikimedia.org/wikipedia/commons/7/7c/Profile_avatar_placeholder_large.png"}
                  alt="Profile Avatar"
                  className="w-full h-full object-cover"
                />
              </div>

              {/* Overlay edit button that appears on hover */}
              <div
                onClick={() => fileInputRef.current.click()}
                className="absolute inset-0 bg-black/40 dark:bg-black/60 rounded-full opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-center justify-center cursor-pointer backdrop-blur-[1px]"
              >
                <span className="text-white font-medium text-xs bg-black/70 px-2 py-1 rounded-md shadow-sm">
                  Change
                </span>
              </div>
            </div>

            <input
              type="file"
              accept="image/*"
              ref={fileInputRef}
              onChange={handleFileChange}
              className="hidden"
            />

            {/* Action Buttons */}
            {!selectedFile ? (
              <button
                type="button"
                onClick={() => fileInputRef.current.click()}
                className="w-full py-2 border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 text-sm font-medium rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Upload New Image
              </button>
            ) : (
              <div className="w-full space-y-2">
                <button
                  type="button"
                  onClick={uploadPhoto}
                  disabled={photoMutation.isPending}
                  className="w-full py-2 bg-slate-800 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-medium rounded-lg hover:bg-slate-900 dark:hover:bg-white transition-colors active:scale-95 shadow-sm"
                >
                  {photoMutation.isPending ? "Uploading..." : "Confirm Upload"}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedFile(null);
                    setPreviewUrl(null);
                  }}
                  disabled={photoMutation.isPending}
                  className="w-full py-1.5 text-slate-500 dark:text-slate-400 text-xs font-medium hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                >
                  Cancel
                </button>
              </div>
            )}

            {/* Upload Status Messages */}
            {photoMutation.isSuccess && (
              <p className="mt-3 text-xs text-green-600 dark:text-green-400 font-medium">
                Photo updated successfully!
              </p>
            )}
            {photoMutation.isError && (
              <p className="mt-3 text-xs text-red-500 dark:text-red-400 font-medium">
                Upload failed. Try again.
              </p>
            )}

            <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-5 transition-colors">
              JPG, PNG, WEBP. Max size: 5MB.
            </p>
          </div>

          {/* Resume PDF Upload Card (S3 Pre-signed Flow) */}
          <div className="bg-white dark:bg-slate-900 shadow-sm rounded-xl p-5 border border-slate-200 dark:border-slate-800 mt-6 transition-colors duration-200">
            <h3 className="text-lg font-semibold text-slate-700 dark:text-slate-200 mb-3 pb-2 border-b border-slate-100 dark:border-slate-800 transition-colors">
              Resume (PDF)
            </h3>

            <input
              type="file"
              accept="application/pdf,.pdf"
              ref={resumeInputRef}
              onChange={handleResumeChange}
              className="hidden"
            />

            {!selectedResume ? (
              <button
                type="button"
                onClick={() => resumeInputRef.current?.click()}
                className="w-full py-2 border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 text-sm font-medium rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Select Resume PDF
              </button>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                  {selectedResume.name} ({(selectedResume.size / 1024).toFixed(1)} KB)
                </p>
                <button
                  type="button"
                  onClick={uploadResume}
                  disabled={resumeMutation.isPending}
                  className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-70"
                >
                  {resumeMutation.isPending ? resumeStep || "Uploading..." : "Upload Resume to S3"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedResume(null);
                    setResumeError("");
                    if (resumeInputRef.current) resumeInputRef.current.value = "";
                  }}
                  disabled={resumeMutation.isPending}
                  className="w-full py-1.5 text-slate-500 dark:text-slate-400 text-xs font-medium hover:text-slate-700 dark:hover:text-slate-200"
                >
                  Cancel
                </button>
              </div>
            )}

            {resumeMutation.isSuccess && (
              <p className="mt-3 text-xs text-green-600 dark:text-green-400 font-medium">
                {resumeMutation.data?.duplicate
                  ? "Identical resume already uploaded!"
                  : "Resume uploaded to S3!"}
              </p>
            )}
            {resumeError && (
              <p className="mt-3 text-xs text-red-500 dark:text-red-400 font-medium">
                {resumeError}
              </p>
            )}

            {/* Latest Resume Status & Download */}
            {!isResumeLoading && latestResumeData?.resume && (
              <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-left space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
                    {latestResumeData.resume.fileName}
                  </span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
                    {latestResumeData.resume.status}
                  </span>
                </div>
                {latestResumeData.resume.status === "READY" &&
                  latestResumeData.resume.extractedSkills?.length > 0 && (
                    <div className="pt-1">
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        Extracted Skills:
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {latestResumeData.resume.extractedSkills.map((skill) => (
                          <span
                            key={skill}
                            className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                {latestResumeData.downloadUrl && (
                  <a
                    href={latestResumeData.downloadUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-block w-full text-center py-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                  >
                    View / Download PDF
                  </a>
                )}
              </div>
            )}

            <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-4 transition-colors">
              PDF only. Direct S3 upload. Max size: 5MB.
            </p>
          </div>
        </div>

      </div>
    </div>
  );
};

export default Profile;
