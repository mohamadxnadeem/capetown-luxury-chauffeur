import React, { useState } from "react";
import {
  Alert,
  Image,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { Button, Text } from "react-native-paper";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { useBookingFormOptions, useCreateBookingFromQuote } from "@/hooks/useBookings";
import { formatApiError } from "@/api/errors";
import type { BookingFromTextMissing, CarOption } from "@/api/types";
import { vehicleLabel } from "@/utils/vehicle";
import VehiclePickerModal from "@/components/VehiclePickerModal";
import { colors } from "@/theme";
import type { RootStackParamList } from "@/navigation/types";

type Nav = NativeStackNavigationProp<RootStackParamList>;

type Picked = {
  uri: string;
  filename: string;
  mimeType: "image/jpeg" | "image/png" | "application/pdf";
  // Only known for PDFs; shown on the file card.
  size?: number;
};

const MAX_BYTES = 10 * 1024 * 1024;

function formatSize(bytes?: number): string {
  if (bytes == null) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Images: the backend takes JPEG, PNG or WebP. Send PNG only when it really is a PNG;
// everything else (HEIC, unknown) goes as JPEG. The picker is asked for
// quality < 1 so iOS re-encodes HEIC photos to real JPEG files.
function toPicked(asset: ImagePicker.ImagePickerAsset): Picked {
  const isPng =
    asset.mimeType === "image/png" || /\.png$/i.test(asset.uri.split("?")[0]);
  return {
    uri: asset.uri,
    filename: `quote-${Date.now()}.${isPng ? "png" : "jpg"}`,
    mimeType: isPng ? "image/png" : "image/jpeg",
  };
}

export default function UploadQuoteScreen() {
  const navigation = useNavigation<Nav>();
  const optionsQuery = useBookingFormOptions();
  const mutation = useCreateBookingFromQuote();

  const [file, setFile] = useState<Picked | null>(null);
  const [carId, setCarId] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Cars the backend sent back on a 422; used instead of the form options.
  const [carOptions, setCarOptions] = useState<CarOption[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [needsCar, setNeedsCar] = useState(false);

  const cars: CarOption[] =
    carOptions ??
    (optionsQuery.data?.vehicles ?? [])
      .filter((v) => v.is_active !== false)
      .map((v) => ({
        id: v.id,
        title: v.title,
        registration_number: v.registration_number ?? null,
      }));
  const selectedCar = cars.find((c) => c.id === carId);

  const pick = async (fromCamera: boolean) => {
    const perm = fromCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert(
        fromCamera ? "Camera permission" : "Photos permission",
        "Allow access in Settings to add the quote."
      );
      return;
    }
    const opts: ImagePicker.ImagePickerOptions = {
      mediaTypes: ["images"],
      quality: 0.9,
      allowsMultipleSelection: false,
    };
    const result = fromCamera
      ? await ImagePicker.launchCameraAsync(opts)
      : await ImagePicker.launchImageLibraryAsync(opts);
    if (result.canceled || result.assets.length === 0) return;
    setFile(toPicked(result.assets[0]));
    setMessage(null);
    setNeedsCar(false);
  };

  const pickPdf = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: "application/pdf",
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (result.canceled || result.assets.length === 0) return;
    const asset = result.assets[0];
    if (asset.size != null && asset.size > MAX_BYTES) {
      setMessage("That PDF is too big. Please choose one under 10 MB.");
      return;
    }
    setFile({
      uri: asset.uri,
      filename: asset.name || `quote-${Date.now()}.pdf`,
      mimeType: "application/pdf",
      size: asset.size ?? undefined,
    });
    setMessage(null);
    setNeedsCar(false);
  };

  const submit = () => {
    if (!file) {
      setMessage("Please choose the quote PDF or image first.");
      return;
    }
    setMessage(null);
    mutation.mutate(
      {
        fileUri: file.uri,
        filename: file.filename,
        mimeType: file.mimeType,
        ...(carId != null ? { car_id: carId } : {}),
      },
      {
        onSuccess: ({ booking, warnings }) => {
          const open = () =>
            navigation.replace("BookingDetail", { bookingId: booking.id });
          if (warnings && warnings.length > 0) {
            Alert.alert(
              "Booking created",
              warnings.map((w) => `- ${w}`).join("\n"),
              [{ text: "Open booking", onPress: open }],
              { cancelable: false }
            );
          } else {
            open();
          }
        },
        onError: (err: any) => {
          const status = err?.response?.status;
          const data = err?.response?.data;
          if (status === 422 && data) {
            const body = data as BookingFromTextMissing;
            setMessage(body.detail || formatApiError(err));
            if (Array.isArray(body.car_options)) setCarOptions(body.car_options);
            if (Array.isArray(body.missing) && body.missing.includes("car")) {
              setNeedsCar(true);
              setMenuOpen(false);
            }
            return;
          }
          // 400, 502, 503 carry a plain-English detail.
          setMessage(
            typeof data?.detail === "string" ? data.detail : formatApiError(err)
          );
        },
      }
    );
  };

  return (
    <ScrollView contentContainerStyle={styles.content} style={styles.flex}>
      <Text style={styles.help}>
        Choose a PDF, screenshot or photo of the client quote. A pending booking is
        created with no driver, using the dates, times, car and prices in the
        quote.
      </Text>

      {file && file.mimeType === "application/pdf" && (
        <View style={styles.fileCard}>
          <MaterialCommunityIcons
            name="file-pdf-box"
            size={40}
            color={colors.primary}
          />
          <View style={styles.fileInfo}>
            <Text style={styles.fileName} numberOfLines={2}>
              {file.filename}
            </Text>
            {file.size != null && (
              <Text style={styles.fileSize}>{formatSize(file.size)}</Text>
            )}
          </View>
        </View>
      )}
      {file && file.mimeType !== "application/pdf" && (
        <Image
          source={{ uri: file.uri }}
          style={styles.preview}
          resizeMode="contain"
        />
      )}

      <View style={styles.pickRow}>
        <Button
          mode="outlined"
          icon="image"
          onPress={() => pick(false)}
          disabled={mutation.isPending}
          style={styles.pickBtn}
        >
          Choose image
        </Button>
        <Button
          mode="outlined"
          icon="camera"
          onPress={() => pick(true)}
          disabled={mutation.isPending}
          style={styles.pickBtn}
        >
          Take photo
        </Button>
      </View>
      <Button
        mode="outlined"
        icon="file-pdf-box"
        onPress={pickPdf}
        disabled={mutation.isPending}
        style={styles.pdfBtn}
      >
        Choose PDF
      </Button>

      {needsCar && (
        <Text style={styles.needCar}>Please pick the car for this job.</Text>
      )}
      <Button
        mode="outlined"
        icon="car"
        onPress={() => setMenuOpen(true)}
        disabled={mutation.isPending}
        style={styles.carBtn}
      >
        {selectedCar
          ? vehicleLabel(selectedCar)
          : "Car (optional, or read from the quote)"}
      </Button>
      <VehiclePickerModal
        visible={menuOpen}
        onDismiss={() => setMenuOpen(false)}
        vehicles={cars}
        selectedId={carId}
        heading="Choose a car"
        onSelect={(c) => {
          setCarId(c.id);
          setNeedsCar(false);
          setMenuOpen(false);
        }}
        extras={[
          {
            key: "none",
            title: "No car picked",
            selected: carId == null,
            onPress: () => {
              setCarId(null);
              setMenuOpen(false);
            },
          },
        ]}
      />

      {message && <Text style={styles.error}>{message}</Text>}

      <Button
        mode="contained"
        onPress={submit}
        loading={mutation.isPending}
        disabled={mutation.isPending || !file}
        style={styles.submit}
        contentStyle={styles.submitContent}
      >
        {mutation.isPending ? "Reading the quote..." : "Create booking"}
      </Button>
      {mutation.isPending && (
        <Text style={styles.wait}>This can take up to a minute.</Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  content: { padding: 16, paddingBottom: 48 },
  help: { color: colors.muted, fontSize: 13, marginBottom: 12 },
  preview: {
    width: "100%",
    height: 320,
    borderRadius: 12,
    backgroundColor: colors.surface,
    marginBottom: 12,
  },
  pickRow: { flexDirection: "row", gap: 10 },
  pickBtn: { flex: 1 },
  pdfBtn: { marginTop: 10 },
  fileCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
    borderRadius: 12,
    backgroundColor: colors.surface,
    marginBottom: 12,
  },
  fileInfo: { flex: 1 },
  fileName: { fontWeight: "600" },
  fileSize: { color: colors.muted, fontSize: 12, marginTop: 2 },
  carBtn: { marginTop: 14, alignSelf: "stretch" },
  needCar: { color: colors.bookedText, marginTop: 14, fontWeight: "600" },
  error: { color: colors.bookedText, marginTop: 14 },
  submit: { marginTop: 18, backgroundColor: colors.primary },
  submitContent: { paddingVertical: 6 },
  wait: { color: colors.muted, textAlign: "center", marginTop: 10 },
});
